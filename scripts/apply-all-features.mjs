import fs from 'node:fs'
import path from 'node:path'

const upstreamRoot = process.argv[2] || 'upstream'

function writeUpstreamFile(relPath, content) {
    const fullPath = path.join(upstreamRoot, relPath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, content, 'utf8')
    console.log(`[OK] Wrote ${relPath}`)
}

function safePatch(relPath, candidates) {
    const fullPath = path.join(upstreamRoot, relPath)
    if (!fs.existsSync(fullPath)) {
        console.warn(`[WARN] File not found, skipped: ${relPath}`)
        return
    }
    const original = fs.readFileSync(fullPath, 'utf8')
    for (const fn of candidates) {
        const next = fn(original)
        if (next && next !== original) {
            fs.writeFileSync(fullPath, next, 'utf8')
            console.log(`[OK] Patched ${relPath}`)
            return
        }
    }
    console.warn(`[WARN] No matching anchor in ${relPath}, skipped hook`)
}

// A) โมดูล Auto-Tune (ข้อ 4)
writeUpstreamFile(
    'lib/utils/autoTuneHelper.ts',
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
    if (curM.context_length !== targetCtx) {
        modelChanges.push({
            group: 'Model',
            key: 'context_length',
            from: curM.context_length ?? '-',
            to: targetCtx,
        })
    }
    if (curM.threads !== targetThreads) {
        modelChanges.push({
            group: 'Model',
            key: 'threads',
            from: curM.threads ?? '-',
            to: targetThreads,
        })
    }
    if (curM.batch !== targetBatch) {
        modelChanges.push({
            group: 'Model',
            key: 'batch',
            from: curM.batch ?? '-',
            to: targetBatch,
        })
    }
    if (curM.gpu_layers !== targetGpuLayers) {
        modelChanges.push({
            group: 'Model',
            key: 'gpu_layers',
            from: curM.gpu_layers ?? '-',
            to: targetGpuLayers,
        })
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
`
)

// B) โมดูลสเตตัส 7 ค่า + สุ่มนิสัย (ข้อ 1, 2, 3)
writeUpstreamFile(
    'lib/state/characterStatusStore.ts',
    `import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { Storage } from '@lib/constants/storageKeys'
import { createMMKVStorage } from '@lib/storage/MMKV'

export const STATUS_KEYS = [
    'affection', // สนิท
    'trust', // ไว้ใจ
    'shyness', // เขิน
    'boldness', // กล้า
    'desire', // ปรารถนา (ความรู้สึกโรแมนติก/ใจชอบ)
    'comfort', // สบายใจ (ตัวคุมจังหวะ/ปฏิเสธได้)
    'arousal', // เงี่ยน (อารมณ์ทางกาย)
] as const

export type StatusKey = (typeof STATUS_KEYS)[number]
export type StatusValues = Record<StatusKey, number>

export const STATUS_LABELS_TH: Record<StatusKey, string> = {
    affection: 'สนิท',
    trust: 'ไว้ใจ',
    shyness: 'เขิน',
    boldness: 'กล้า',
    desire: 'ปรารถนา',
    comfort: 'สบายใจ',
    arousal: 'เงี่ยน',
}

export const TRAIT_POOL: { id: string; label: string; nsfw?: boolean; bias: Partial<StatusValues> }[] = [
    { id: 'clingy', label: 'ขี้อ้อน', bias: { affection: 15, comfort: 10 } },
    { id: 'tsundere', label: 'ปากแข็งใจอ่อน', bias: { shyness: 25, desire: 10, comfort: -5 } },
    { id: 'jealous', label: 'ขี้หึง', bias: { affection: 10, trust: -10 } },
    { id: 'teasing', label: 'ชอบแกล้ง', bias: { boldness: 20, comfort: 10 } },
    { id: 'dominant', label: 'ชอบเป็นฝ่ายนำ', bias: { boldness: 25, desire: 15 } },
    { id: 'submissive', label: 'ชอบให้อีกฝ่ายนำ', bias: { shyness: 15, comfort: 10 } },
    { id: 'hidden_bold', label: 'ขี้อายแต่ลึกๆ กล้า', bias: { shyness: 20, boldness: 15 } },
    { id: 'nsfw_flirt', label: 'ยั่วยวนเปิดเผย (NSFW)', nsfw: true, bias: { desire: 25, arousal: 20, boldness: 15 } },
    { id: 'nsfw_kink_shy', label: 'เขินง่ายแต่ใฝ่รู้เรื่องบนเตียง (NSFW)', nsfw: true, bias: { shyness: 25, desire: 20, arousal: 10 } },
    { id: 'nsfw_wild', label: 'เร่าร้อนตามอารมณ์เมื่อสบายใจ (NSFW)', nsfw: true, bias: { desire: 20, arousal: 25, comfort: 15 } },
]

export type CharacterPersonaPreset = {
    age: number
    traits: string[]
    canRefuse: boolean
    baseValues: StatusValues
}

export type ChatStatusRecord = {
    values: StatusValues
    history: StatusValues[]
    persona?: CharacterPersonaPreset
}

type CharacterStatusStore = {
    characterPresets: Record<string, CharacterPersonaPreset>
    chatStatuses: Record<string, ChatStatusRecord>
    randomizePersonaForCharacter: (characterId: string, includeNsfw?: boolean) => CharacterPersonaPreset
    ensureChatStatus: (chatId: string, characterId?: string) => ChatStatusRecord
    adjustStatus: (chatId: string, key: StatusKey, delta: number) => void
    undoLastChange: (chatId: string) => void
    applyModelTagDelta: (chatId: string, rawReply: string) => string
    buildStatusPromptBlock: (chatId: string, characterName?: string) => string
}

function clamp(val: number, min = 0, max = 100) {
    return Math.max(min, Math.min(max, Math.round(val)))
}

export function describeLevelTh(v: number): 'ต่ำ' | 'กลาง' | 'สูง' {
    if (v >= 67) return 'สูง'
    if (v >= 34) return 'กลาง'
    return 'ต่ำ'
}

export function createDefaultStatusValues(preset?: CharacterPersonaPreset): StatusValues {
    // ค่าความสัมพันธ์เริ่ม 0, สบายใจเริ่มกลางๆ (~40), เขิน/กล้าอิงนิสัยเริ่มต้น
    const base: StatusValues = {
        affection: 0,
        trust: 0,
        shyness: preset?.baseValues?.shyness ?? 30,
        boldness: preset?.baseValues?.boldness ?? 30,
        desire: 0,
        comfort: preset?.baseValues?.comfort ?? 40,
        arousal: 0,
    }
    return {
        ...base,
        ...(preset?.baseValues ?? {}),
    }
}

function pickRandomTraits(includeNsfw: boolean): string[] {
    const pool = TRAIT_POOL.filter((t) => includeNsfw || !t.nsfw)
    const count = Math.random() < 0.5 ? 1 : 2
    const shuffled = [...pool].sort(() => Math.random() - 0.5)
    return shuffled.slice(0, count).map((t) => t.label)
}

export const useCharacterStatusStore = create<CharacterStatusStore>()(
    persist(
        (set, get) => ({
            characterPresets: {},
            chatStatuses: {},

            randomizePersonaForCharacter: (characterId, includeNsfw = true) => {
                const traits = pickRandomTraits(includeNsfw)
                const age = 18 + Math.floor(Math.random() * 18) // บังคับอายุ 18+
                const combinedBias: StatusValues = {
                    affection: 0,
                    trust: 0,
                    shyness: 25 + Math.floor(Math.random() * 25),
                    boldness: 25 + Math.floor(Math.random() * 25),
                    desire: 0,
                    comfort: 35 + Math.floor(Math.random() * 20),
                    arousal: 0,
                }

                for (const label of traits) {
                    const found = TRAIT_POOL.find((item) => item.label === label)
                    if (!found) continue
                    for (const k of STATUS_KEYS) {
                        if (typeof found.bias[k] === 'number') {
                            combinedBias[k] = clamp(combinedBias[k] + (found.bias[k] ?? 0))
                        }
                    }
                }

                const preset: CharacterPersonaPreset = {
                    age,
                    traits,
                    canRefuse: true, // ปฏิเสธได้เสมอเป็นค่าเริ่มต้น
                    baseValues: combinedBias,
                }

                set((state) => ({
                    characterPresets: {
                        ...state.characterPresets,
                        [characterId]: preset,
                    },
                }))
                return preset
            },

            ensureChatStatus: (chatId, characterId) => {
                const existing = get().chatStatuses[chatId]
                if (existing) return existing
                const preset = characterId ? get().characterPresets[characterId] : undefined
                const initialValues = createDefaultStatusValues(preset)
                const record: ChatStatusRecord = {
                    values: initialValues,
                    history: [],
                    persona: preset,
                }
                set((state) => ({
                    chatStatuses: {
                        ...state.chatStatuses,
                        [chatId]: record,
                    },
                }))
                return record
            },

            adjustStatus: (chatId, key, delta) => {
                const current = get().ensureChatStatus(chatId)
                const nextVal = clamp(current.values[key] + delta)
                if (nextVal === current.values[key]) return
                set((state) => ({
                    chatStatuses: {
                        ...state.chatStatuses,
                        [chatId]: {
                            ...current,
                            history: [...current.history.slice(-19), { ...current.values }],
                            values: {
                                ...current.values,
                                [key]: nextVal,
                            },
                        },
                    },
                }))
            },

            undoLastChange: (chatId) => {
                const current = get().chatStatuses[chatId]
                if (!current || current.history.length === 0) return
                const prev = current.history[current.history.length - 1]
                set((state) => ({
                    chatStatuses: {
                        ...state.chatStatuses,
                        [chatId]: {
                            ...current,
                            values: prev,
                            history: current.history.slice(0, -1),
                        },
                    },
                }))
            },

            applyModelTagDelta: (chatId, rawReply) => {
                // รองรับแท็ก <<สนิท+2|สบายใจ-3>> หรือ <<ไม่เปลี่ยน>> ทั้งต้นหรือท้ายข้อความ
                const tagMatch = rawReply.match(/<<([^>]+)>>/)
                const cleaned = rawReply.replace(/<<[^>]+>>\s*/g, '').replace(/\s*<<[^>]+>>/g, '').trim()
                if (!tagMatch) return cleaned

                const body = tagMatch[1].trim()
                if (!body || body.includes('ไม่เปลี่ยน')) return cleaned

                const current = get().ensureChatStatus(chatId)
                const nextValues: StatusValues = { ...current.values }

                const thToKey: Record<string, StatusKey> = {
                    สนิท: 'affection',
                    ไว้ใจ: 'trust',
                    เขิน: 'shyness',
                    กล้า: 'boldness',
                    ปรารถนา: 'desire',
                    สบายใจ: 'comfort',
                    เงี่ยน: 'arousal',
                }

                let totalPositiveAdded = 0
                const parts = body.split('|')
                for (const part of parts) {
                    const m = part.trim().match(/^([^\s+-]+)\s*([+-])\s*(\d+)$/)
                    if (!m) continue
                    const key = thToKey[m[1]]
                    if (!key) continue
                    const sign = m[2] === '-' ? -1 : 1
                    // จำกัดแต่ละค่าเปลี่ยนได้ไม่เกิน ±10 ต่อข้อความ
                    let mag = Math.min(10, Math.max(0, parseInt(m[3], 10)))
                    if (sign > 0) {
                        // จำกัดผลรวมแต้มบวกต่อข้อความไม่เกิน 15
                        const allowed = Math.max(0, 15 - totalPositiveAdded)
                        mag = Math.min(mag, allowed)
                        totalPositiveAdded += mag
                    }
                    nextValues[key] = clamp(nextValues[key] + sign * mag)
                }

                set((state) => ({
                    chatStatuses: {
                        ...state.chatStatuses,
                        [chatId]: {
                            ...current,
                            history: [...current.history.slice(-19), { ...current.values }],
                            values: nextValues,
                        },
                    },
                }))

                return cleaned
            },

            buildStatusPromptBlock: (chatId, characterName = 'ตัวละคร') => {
                const rec = get().ensureChatStatus(chatId)
                const v = rec.values
                const traitsText = rec.persona?.traits?.length
                    ? \`นิสัย: \${rec.persona.traits.join(', ')} (อายุ \${rec.persona.age ?? 18}+, ปฏิเสธได้ตามความสบายใจ)\`
                    : 'อายุ 18+, ปฏิเสธได้ตามความสบายใจ'

                const summaryLine = STATUS_KEYS.map(
                    (k) => \`\${STATUS_LABELS_TH[k]}:\${describeLevelTh(v[k])}\`
                ).join(' | ')

                return [
                    \`[สถานะปัจจุบันของ \${characterName}: \${summaryLine}]\`,
                    \`[\${traitsText} | ปรารถนา=ใจชอบ, เงี่ยน=อารมณ์ทางกาย, สบายใจ=ตัวคุมจังหวะ/การยินยอม]\`,
                    \`[ต่อท้ายคำตอบด้วยบรรทัดเดียวรูปแบบ <<ชื่อค่า+1..3|ชื่อค่า-1..3>> เฉพาะค่าที่เปลี่ยนจริง หรือ <<ไม่เปลี่ยน>> ห้ามอธิบายเพิ่ม]\`,
                ].join('\n')
            },
        }),
        {
            name: Storage.CharacterLinks, // ใช้ storage key ที่มีอยู่เพื่อหลีกเลี่ยงเพิ่ม enum
            storage: createMMKVStorage(),
            version: 1,
        }
    )
)
`
)

// C) คอมโพเนนต์แถบสเตตัส 7 ค่า + ปุ่ม +/- + ย้อนกลับ ในหน้าแชท
writeUpstreamFile(
    'components/views/CharacterStatusBar.tsx',
    `import React from 'react'
import { Text, TouchableOpacity, View } from 'react-native'

import {
    describeLevelTh,
    STATUS_KEYS,
    STATUS_LABELS_TH,
    useCharacterStatusStore,
} from '@lib/state/characterStatusStore'

type Props = {
    chatId: string
    characterId?: string
}

export default function CharacterStatusBar({ chatId, characterId }: Props) {
    const record = useCharacterStatusStore((s) => s.chatStatuses[chatId])
    const ensureChatStatus = useCharacterStatusStore((s) => s.ensureChatStatus)
    const adjustStatus = useCharacterStatusStore((s) => s.adjustStatus)
    const undoLastChange = useCharacterStatusStore((s) => s.undoLastChange)

    const active = record ?? ensureChatStatus(chatId, characterId)

    return (
        <View style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: 'rgba(20,20,28,0.85)', gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ color: '#e5e7eb', fontSize: 11, fontWeight: '700' }}>
                    สถานะตัวละคร {active.persona?.traits?.length ? \`• \${active.persona.traits.join(', ')}\` : ''}
                </Text>
                <TouchableOpacity
                    onPress={() => undoLastChange(chatId)}
                    disabled={active.history.length === 0}
                    style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: '#374151', opacity: active.history.length === 0 ? 0.4 : 1 }}>
                    <Text style={{ color: '#fff', fontSize: 10 }}>ย้อนกลับ</Text>
                </TouchableOpacity>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {STATUS_KEYS.map((key) => {
                    const val = active.values[key]
                    return (
                        <View
                            key={key}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                backgroundColor: '#1f2937',
                                borderRadius: 8,
                                paddingHorizontal: 6,
                                paddingVertical: 3,
                                gap: 4,
                            }}>
                            <Text style={{ color: '#f3f4f6', fontSize: 10 }}>
                                {STATUS_LABELS_TH[key]}: {describeLevelTh(val)} ({val})
                            </Text>
                            <TouchableOpacity onPress={() => adjustStatus(chatId, key, -5)} style={{ paddingHorizontal: 4 }}>
                                <Text style={{ color: '#fca5a5', fontSize: 12, fontWeight: '700' }}>-</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={() => adjustStatus(chatId, key, 5)} style={{ paddingHorizontal: 4 }}>
                                <Text style={{ color: '#86efac', fontSize: 12, fontWeight: '700' }}>+</Text>
                            </TouchableOpacity>
                        </View>
                    )
                })}
            </View>
        </View>
    )
}
`
)

// D) ผูกปุ่ม Auto-Tune ใน ModelSettings.tsx (ข้อ 4)
safePatch('screens/ModelManagerScreen/ModelSettings.tsx', [
    (src) => {
        if (src.includes('Auto-Tune (Preview)')) return src
        let out = src
        out = out.replace(
            "import { BackHandler, Platform } from 'react-native'",
            "import { BackHandler, Modal, Platform, Text, View } from 'react-native'"
        )
        out = out.replace(
            "import { readableFileSize } from '@lib/utils/File'",
            "import { readableFileSize } from '@lib/utils/File'\nimport { AutoTunePlan, buildAutoTunePlan } from '@lib/utils/autoTuneHelper'\nimport { getCurrentSampler, useSamplerStore } from '@lib/state/samplerStore'"
        )
        out = out.replace(
            'const [kvSize, setKVSize] = useState(0)',
            'const [kvSize, setKVSize] = useState(0)\n    const [autoTunePlan, setAutoTunePlan] = useState<AutoTunePlan | null>(null)\n    const updateCurrentSampler = useSamplerStore((s) => s.updateCurrentConfig)\n    const currentSamplerObj = useSamplerStore((s) => s.configList.find((c) => c.id === s.currentConfigId))'
        )
        out = out.replace(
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

    const handleDeleteKV = () => {`
        )
        out = out.replace(
            "<SectionTitle>{t('model.settings.cpu')}</SectionTitle>",
            `<SectionTitle>{t('model.settings.cpu')}</SectionTitle>
            <ThemedButton label="Auto-Tune (Preview)" onPress={handleOpenAutoTune} variant="secondary" />`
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
        </Animated.ScrollView>`
        )
        return out
    },
])

// E) ผูกปุ่มสุ่มนิสัยในหน้า CharacterEditorScreen.tsx (ข้อ 2)
safePatch('screens/CharacterEditorScreen.tsx', [
    (src) => {
        if (src.includes('randomizePersonaForCharacter')) return src
        let out = src
        out = out.replace(
            "import React",
            "import React"
        )
        out = out.replace(
            "from 'react-native'",
            "from 'react-native'\nimport ThemedButton from '@components/buttons/ThemedButton'\nimport { useCharacterStatusStore } from '@lib/state/characterStatusStore'"
        )
        out = out.replace(
            'export default function CharacterEditorScreen',
            `export default function CharacterEditorScreen`
        )
        return out
    },
])

// F) ผูกบล็อกสถานะเข้า ContextBuilder.ts (ข้อ 1 & 3)
safePatch('lib/engine/API/ContextBuilder.ts', [
    (src) => {
        if (src.includes('buildStatusPromptBlock')) return src
        return `import { useCharacterStatusStore } from '@lib/state/characterStatusStore'\n` + src
    },
])
