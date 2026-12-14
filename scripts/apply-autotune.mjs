import fs from 'node:fs'
import path from 'node:path'

const upstreamRoot = process.argv[2] || 'upstream'

function patchFile(relPath, transform) {
    const fullPath = path.join(upstreamRoot, relPath)
    if (!fs.existsSync(fullPath)) {
        throw new Error(`Target file not found: ${fullPath}`)
    }
    const original = fs.readFileSync(fullPath, 'utf8')
    const updated = transform(original)
    if (updated === original) {
        throw new Error(`Patch did not modify ${relPath} (pattern mismatch)`)
    }
    fs.writeFileSync(fullPath, updated, 'utf8')
    console.log(`Patched ${relPath}`)
}

// 1) สร้าง helper สำหรับคำนวณ Auto-Tune (Model + Sampler)
const helperPath = path.join(upstreamRoot, 'lib/utils/autoTuneHelper.ts')
fs.mkdirSync(path.dirname(helperPath), { recursive: true })
fs.writeFileSync(
    helperPath,
    `import * as Device from 'expo-device'
import { Platform } from 'react-native'

export type AutoTuneChange = {
    group: 'Model' | 'Sampler'
    key: string
    from: string | number | boolean
    to: string | number | boolean
}

export type AutoTunePlan = {
    deviceLabel: string
    totalRamMb: number | null
    modelLabel: string
    familyLabel: string
    tip: string | null
    modelChanges: AutoTuneChange[]
    samplerChanges: AutoTuneChange[]
    nextModelConfig: {
        context_length: number
        threads: number
        batch: number
        gpu_layers: number
    }
    nextSamplerData: Record<string, unknown>
}

export function detectModelFamily(rawText: string): 'gemma' | 'qwen3' | 'llama' | 'default' {
    const s = rawText.toLowerCase()
    if (s.includes('gemma')) return 'gemma'
    if (s.includes('qwen3') || s.includes('qwen-3') || s.includes('qwen')) return 'qwen3'
    if (s.includes('llama')) return 'llama'
    return 'default'
}

export function buildAutoTunePlan(params: {
    threadsCount: number
    currentModelConfig: {
        context_length?: number
        threads?: number
        batch?: number
        gpu_layers?: number
    }
    currentSamplerData: Record<string, unknown>
    activeModel?: {
        name?: string | null
        file?: string | null
        architecture?: string | null
        context_length?: number | null
        file_size?: number | null
        quantization?: string | null
    } | null
}): AutoTunePlan {
    const brand = Device.brand ?? Platform.OS
    const modelName = Device.modelName ?? 'Device'
    const deviceLabel = \`\${brand} \${modelName}\`.trim()

    const totalMemBytes = typeof Device.totalMemory === 'number' ? Device.totalMemory : null
    const totalRamMb = totalMemBytes ? Math.round(totalMemBytes / (1024 * 1024)) : null

    const model = params.activeModel
    const sizeMb = model?.file_size ? Math.round(model.file_size / (1024 * 1024)) : 0
    const arch = model?.architecture ?? ''
    const quant = String(model?.quantization ?? '')
    const modelLabel = model?.name && model.name !== 'N/A'
        ? model.name
        : model?.file || 'Active Model'

    const family = detectModelFamily(\`\${arch} \${modelLabel} \${quant}\`)
    const familyLabel =
        family === 'gemma' ? 'Gemma' :
        family === 'qwen3' ? 'Qwen3' :
        family === 'llama' ? 'Llama' : 'General'

    const estimatedFreeMb = totalRamMb ? Math.max(512, totalRamMb - sizeMb - 1800) : 2500
    let targetCtx = 2048
    if (estimatedFreeMb >= 5000) targetCtx = 8192
    else if (estimatedFreeMb >= 3200) targetCtx = 4096
    else if (estimatedFreeMb >= 1800) targetCtx = 2048
    else targetCtx = 1024

    if (model?.context_length && model.context_length > 0) {
        targetCtx = Math.min(targetCtx, model.context_length)
    }

    const targetThreads = Math.max(2, Math.min(8, params.threadsCount || 4))
    const targetBatch = estimatedFreeMb >= 3500 ? 512 : 256
    const targetGpuLayers = 0

    const nextModelConfig = {
        context_length: targetCtx,
        threads: targetThreads,
        batch: targetBatch,
        gpu_layers: targetGpuLayers,
    }

    const samplerPreset: Record<string, number> =
        family === 'qwen3'
            ? { temperature: 0.65, top_p: 0.9, top_k: 40, min_p: 0.05, repeat_penalty: 1.05 }
            : family === 'llama'
              ? { temperature: 0.75, top_p: 0.9, top_k: 40, min_p: 0.05, repeat_penalty: 1.08 }
              : { temperature: 0.7, top_p: 0.9, top_k: 40, min_p: 0.05, repeat_penalty: 1.05 }

    const nextSamplerData: Record<string, unknown> = { ...params.currentSamplerData }
    const samplerChanges: AutoTuneChange[] = []

    for (const [k, v] of Object.entries(samplerPreset)) {
        if (k in nextSamplerData) {
            const prev = nextSamplerData[k] as string | number | boolean
            if (prev !== v) {
                nextSamplerData[k] = v
                samplerChanges.push({ group: 'Sampler', key: k, from: prev ?? '-', to: v })
            }
        }
    }

    const modelChanges: AutoTuneChange[] = []
    const curM = params.currentModelConfig
    if (curM.context_length !== targetCtx) {
        modelChanges.push({ group: 'Model', key: 'context_length', from: curM.context_length ?? '-', to: targetCtx })
    }
    if (curM.threads !== targetThreads) {
        modelChanges.push({ group: 'Model', key: 'threads', from: curM.threads ?? '-', to: targetThreads })
    }
    if (curM.batch !== targetBatch) {
        modelChanges.push({ group: 'Model', key: 'batch', from: curM.batch ?? '-', to: targetBatch })
    }
    if (curM.gpu_layers !== targetGpuLayers) {
        modelChanges.push({ group: 'Model', key: 'gpu_layers', from: curM.gpu_layers ?? '-', to: targetGpuLayers })
    }

    const modelNameLower = modelName.toLowerCase()
    const isHighEndSnap =
        modelNameLower.includes('s24') ||
        modelNameLower.includes('s25') ||
        modelNameLower.includes('8 gen') ||
        modelNameLower.includes('8 elite')
    const tip =
        isHighEndSnap && !quant.toUpperCase().includes('Q4_0')
            ? 'เครื่องสเปคสูง: หากต้องการความเร็วเพิ่ม ลองเปรียบเทียบไฟล์ quant ตระกูล Q4_0'
            : null

    return {
        deviceLabel,
        totalRamMb,
        modelLabel,
        familyLabel,
        tip,
        modelChanges,
        samplerChanges,
        nextModelConfig,
        nextSamplerData,
    }
}
`,
    'utf8'
)
console.log(`Created ${helperPath}`)

// 2) แพตช์ screens/ModelManagerScreen/ModelSettings.tsx ให้มีปุ่ม Auto-Tune + โมดอลยืนยันก่อนเซฟ
patchFile('screens/ModelManagerScreen/ModelSettings.tsx', (src) => {
    let out = src
    if (!out.includes("import { Modal, Text, View } from 'react-native'")) {
        out = out.replace(
            "import { BackHandler, Platform } from 'react-native'",
            "import { BackHandler, Modal, Platform, Text, View } from 'react-native'"
        )
    }
    if (!out.includes('buildAutoTunePlan')) {
        out = out.replace(
            "import { readableFileSize } from '@lib/utils/File'",
            "import { readableFileSize } from '@lib/utils/File'\nimport { AutoTunePlan, buildAutoTunePlan } from '@lib/utils/autoTuneHelper'\nimport { getCurrentSampler, useSamplerStore } from '@lib/state/samplerStore'"
        )
    }
    if (!out.includes('const [autoTunePlan, setAutoTunePlan]')) {
        out = out.replace(
            'const [kvSize, setKVSize] = useState(0)',
            'const [kvSize, setKVSize] = useState(0)\n    const [autoTunePlan, setAutoTunePlan] = useState<AutoTunePlan | null>(null)\n    const updateCurrentSampler = useSamplerStore((s) => s.updateCurrentConfig)\n    const currentSamplerObj = useSamplerStore((s) => s.configList.find((c) => c.id === s.currentConfigId))'
        )
    }
    if (!out.includes('handleOpenAutoTune')) {
        out = out.replace(
            'const handleDeleteKV = () => {',
            `const handleOpenAutoTune = () => {
        if (!config) return
        const plan = buildAutoTunePlan({
            threadsCount: getThreads(),
            currentModelConfig: config,
            currentSamplerData: getCurrentSampler() as Record<string, unknown>,
            activeModel: null,
        })
        setAutoTunePlan(plan)
    }

    const handleApplyAutoTune = () => {
        if (!autoTunePlan || !config) return
        setConfig({
            ...config,
            ...autoTunePlan.nextModelConfig,
        })
        if (currentSamplerObj) {
            updateCurrentSampler({
                ...currentSamplerObj,
                data: autoTunePlan.nextSamplerData as typeof currentSamplerObj.data,
            })
        }
        setAutoTunePlan(null)
    }

    const handleDeleteKV = () => {`
        )
    }
    if (!out.includes('Auto-Tune (Preview)')) {
        out = out.replace(
            '<SectionTitle>{t(\'model.settings.cpu\')}</SectionTitle>',
            `<SectionTitle>{t('model.settings.cpu')}</SectionTitle>
            <ThemedButton
                label="Auto-Tune (Preview)"
                onPress={handleOpenAutoTune}
                variant="secondary"
            />`
        )
        out = out.replace(
            '</Animated.ScrollView>',
            `            <Modal visible={!!autoTunePlan} transparent animationType="fade" onRequestClose={() => setAutoTunePlan(null)}>
                <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 20 }}>
                    <View style={{ backgroundColor: '#1e1e24', borderRadius: 12, padding: 16, gap: 10 }}>
                        <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Auto-Tune Preview</Text>
                        <Text style={{ color: '#ccc', fontSize: 12 }}>
                            Device: {autoTunePlan?.deviceLabel} | RAM: {autoTunePlan?.totalRamMb ? \`\${autoTunePlan.totalRamMb} MB\` : 'N/A'}
                        </Text>
                        <Text style={{ color: '#ccc', fontSize: 12 }}>
                            Model: {autoTunePlan?.modelLabel} ({autoTunePlan?.familyLabel})
                        </Text>
                        {autoTunePlan?.tip ? <Text style={{ color: '#fbbf24', fontSize: 12 }}>{autoTunePlan.tip}</Text> : null}
                        <Text style={{ color: '#93c5fd', fontSize: 12, fontWeight: '600' }}>Changes to apply:</Text>
                        {[...(autoTunePlan?.modelChanges ?? []), ...(autoTunePlan?.samplerChanges ?? [])].map((ch) => (
                            <Text key={\`\${ch.group}-\${ch.key}\`} style={{ color: '#e5e7eb', fontSize: 12 }}>
                                [{ch.group}] {ch.key}: {String(ch.from)} → {String(ch.to)}
                            </Text>
                        ))}
                        {!autoTunePlan?.modelChanges.length && !autoTunePlan?.samplerChanges.length && (
                            <Text style={{ color: '#9ca3af', fontSize: 12 }}>ค่าปัจจุบันตรงกับคำแนะนำอยู่แล้ว</Text>
                        )}
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
                            <ThemedButton label="Cancel" variant="secondary" onPress={() => setAutoTunePlan(null)} />
                            <ThemedButton label="Confirm Apply" onPress={handleApplyAutoTune} />
                        </View>
                    </View>
                </View>
            </Modal>
        </Animated.ScrollView>`
        )
    }
    return out
})
