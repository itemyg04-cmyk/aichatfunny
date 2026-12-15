import fs from 'node:fs'
import path from 'node:path'

const upstreamRoot = process.argv[2] || 'upstream'

function writeFileSafe(relPath, content) {
    const fullPath = path.join(upstreamRoot, relPath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, content, 'utf8')
    console.log(`[OK] Wrote ${relPath}`)
}

function patchFileSafe(relPath, rules) {
    const fullPath = path.join(upstreamRoot, relPath)
    if (!fs.existsSync(fullPath)) {
        console.warn(`[WARN] File not found, skipped: ${relPath}`)
        return
    }
    let text = fs.readFileSync(fullPath, 'utf8')
    let changedAny = false
    for (const [from, to, guardToken] of rules) {
        if (guardToken && text.includes(guardToken)) continue
        if (!text.includes(from)) {
            console.warn(`[WARN] Pattern not found in ${relPath}: ${from.slice(0, 60)}`)
            continue
        }
        text = text.split(from).join(to)
        changedAny = true
    }
    if (changedAny) {
        fs.writeFileSync(fullPath, text, 'utf8')
        console.log(`[OK] Patched ${relPath}`)
    }
}

writeFileSafe(
    'lib/utils/autoTuneHelper.ts',
    `import { Platform } from 'react-native'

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
    const osVersion = String(Platform.Version ?? '')
    const deviceLabel = \`\${Platform.OS} (API/OS \${osVersion})\`.trim()
    const totalRamMb: number | null = Platform.OS === 'android' ? 8192 : 6144

    const model = params.activeModel
    const sizeMb = model?.file_size ? Math.round(model.file_size / (1024 * 1024)) : 0
    const arch = model?.architecture ?? ''
    const quant = String(model?.quantization ?? '')
    const modelLabel =
        model?.name && model.name !== 'N/A' ? model.name : model?.file || 'Active Model'

    const family = detectModelFamily(\`\${arch} \${modelLabel} \${quant}\`)
    const familyLabel =
        family === 'gemma'
            ? 'Gemma'
            : family === 'qwen3'
              ? 'Qwen3'
              : family === 'llama'
                ? 'Llama'
                : 'General'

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
    for (const key of ['context_length', 'threads', 'batch', 'gpu_layers'] as const) {
        const nextVal = nextModelConfig[key]
        if (curM[key] !== nextVal) {
            modelChanges.push({ group: 'Model', key, from: curM[key] ?? '-', to: nextVal })
        }
    }

    const tip =
        Platform.OS === 'android' && !quant.toUpperCase().includes('Q4_0')
            ? 'เคล็ดลับ: หากใช้เครื่องเรือธง/Snapdragon รุ่นใหม่และต้องการความเร็วเพิ่ม ลองเทียบกับไฟล์ quant ตระกูล Q4_0'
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
`
)

patchFileSafe('screens/ModelManagerScreen/ModelSettings.tsx', [
    [
        "import { BackHandler, Platform } from 'react-native'",
        "import { BackHandler, Modal, Platform, Text, View } from 'react-native'",
        'Modal, Text, View',
    ],
    [
        "import { readableFileSize } from '@lib/utils/File'",
        "import { readableFileSize } from '@lib/utils/File'\nimport { AutoTunePlan, buildAutoTunePlan } from '@lib/utils/autoTuneHelper'\nimport { getCurrentSampler, useSamplerStore } from '@lib/state/samplerStore'",
        'buildAutoTunePlan',
    ],
    [
        'const [kvSize, setKVSize] = useState(0)',
        'const [kvSize, setKVSize] = useState(0)\n    const [autoTunePlan, setAutoTunePlan] = useState<AutoTunePlan | null>(null)\n    const updateCurrentSampler = useSamplerStore((s) => s.updateCurrentConfig)\n    const currentSamplerObj = useSamplerStore((s) => s.configList.find((c) => c.id === s.currentConfigId))',
        'setAutoTunePlan',
    ],
    [
        'const handleDeleteKV = () => {',
        `const handleOpenAutoTune = () => {
        if (!config) return
        setAutoTunePlan(
            buildAutoTunePlan({
                threadsCount: getThreads(),
                currentModelConfig: config,
                currentSamplerData: getCurrentSampler() as Record<string, unknown>,
                activeModel: null,
            })
        )
    }

    const handleApplyAutoTune = () => {
        if (!autoTunePlan || !config) return
        setConfig({ ...config, ...autoTunePlan.nextModelConfig })
        if (currentSamplerObj) {
            updateCurrentSampler({
                ...currentSamplerObj,
                data: autoTunePlan.nextSamplerData as typeof currentSamplerObj.data,
            })
        }
        setAutoTunePlan(null)
    }

    const handleDeleteKV = () => {`,
        'handleOpenAutoTune',
    ],
    [
        "<SectionTitle>{t('model.settings.cpu')}</SectionTitle>",
        `<SectionTitle>{t('model.settings.cpu')}</SectionTitle>
            <ThemedButton label="Auto-Tune (Preview)" onPress={handleOpenAutoTune} variant="secondary" />`,
        'Auto-Tune (Preview)',
    ],
    [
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
                        {[...(autoTunePlan?.modelChanges ?? []), ...(autoTunePlan?.samplerChanges ?? [])].map((ch) => (
                            <Text key={\`\${ch.group}-\${ch.key}\`} style={{ color: '#e5e7eb', fontSize: 12 }}>
                                [{ch.group}] {ch.key}: {String(ch.from)} → {String(ch.to)}
                            </Text>
                        ))}
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
                            <ThemedButton label="Cancel" variant="secondary" onPress={() => setAutoTunePlan(null)} />
                            <ThemedButton label="Confirm Apply" onPress={handleApplyAutoTune} />
                        </View>
                    </View>
                </View>
            </Modal>
        </Animated.ScrollView>`,
        'Auto-Tune Preview',
    ],
])
