// Adds the auto-configuration feature to a checked-out ChatterUI.
// Usage: node scripts/apply-autoconfig.mjs <path-to-upstream>
import fs from 'node:fs'
import path from 'node:path'

const root = process.argv[2]
if (!root) throw new Error('usage: node apply-autoconfig.mjs <upstream dir>')

const files = {
    'lib/autoconfig/plan.ts': String.raw`import { getTotalMemory } from '@vali98/react-native-cpu-info'
import * as Device from 'expo-device'

import { SamplerConfigData, SamplerID } from '@lib/constants/SamplerData'
import type { LlamaConfig } from '@lib/engine/Local/LlamaLocal'

const GB = 1024 ** 3

export type SamplerFamily = 'gemma' | 'qwen' | 'llama' | 'other'

export type AutoModel = {
    name: string
    architecture: string
    file_size: number
    context_length: number
}

export type AutoPlan = {
    deviceLabel: string
    ramGB: number
    model: AutoModel
    family: SamplerFamily
    next: LlamaConfig
    samplerName: string
    samplerData: SamplerConfigData
}

type Preset = { name: string; values: Partial<Record<SamplerID, number>> }

// Starting points for roleplay with small local models. They are a first guess, not a rule:
// tweak them in the Samplers screen afterwards.
const presets: Record<SamplerFamily, Preset> = {
    gemma: {
        name: 'Auto (Gemma)',
        values: {
            [SamplerID.TEMPERATURE]: 0.8,
            [SamplerID.TOP_K]: 64,
            [SamplerID.TOP_P]: 0.95,
            [SamplerID.MIN_P]: 0.05,
            [SamplerID.REPETITION_PENALTY]: 1.05,
        },
    },
    qwen: {
        name: 'Auto (Qwen)',
        values: {
            [SamplerID.TEMPERATURE]: 0.7,
            [SamplerID.TOP_K]: 20,
            [SamplerID.TOP_P]: 0.8,
            [SamplerID.MIN_P]: 0,
            [SamplerID.REPETITION_PENALTY]: 1.05,
        },
    },
    llama: {
        name: 'Auto (Llama)',
        values: {
            [SamplerID.TEMPERATURE]: 0.8,
            [SamplerID.TOP_K]: 40,
            [SamplerID.TOP_P]: 0.9,
            [SamplerID.MIN_P]: 0.05,
            [SamplerID.REPETITION_PENALTY]: 1.1,
        },
    },
    other: {
        name: 'Auto (General)',
        values: {
            [SamplerID.TEMPERATURE]: 0.8,
            [SamplerID.TOP_K]: 40,
            [SamplerID.TOP_P]: 0.95,
            [SamplerID.MIN_P]: 0.05,
            [SamplerID.REPETITION_PENALTY]: 1.05,
        },
    },
}

export const getFamily = (architecture: string): SamplerFamily => {
    const a = (architecture ?? '').toLowerCase()
    if (a.startsWith('gemma')) return 'gemma'
    if (a.startsWith('qwen')) return 'qwen'
    if (a.startsWith('llama')) return 'llama'
    return 'other'
}

const readMemory = (): number => {
    try {
        return getTotalMemory()
    } catch {
        return 0
    }
}

const roundDown = (value: number, step: number) => Math.floor(value / step) * step

export const computeConfig = (
    current: LlamaConfig,
    model: AutoModel,
    totalMemory: number
): LlamaConfig => {
    // Unknown memory: assume a mid-range phone.
    const ram = totalMemory > 0 ? totalMemory : 6 * GB

    const threads = ram >= 10 * GB ? 5 : ram >= 5.5 * GB ? 4 : 3
    const batch = ram >= 8 * GB ? 512 : 256

    // Same 60% memory budget the app uses for its model recommendations.
    const budget = ram * 0.6
    // Conservative KV-cache guess (about 130 KB per token per GB of model file).
    const kvPerToken = Math.max(model.file_size * 0.00013, 64 * 1024)
    const free = budget - model.file_size
    let ctx = free > 0 ? free / kvPerToken : 2048
    const modelMax = model.context_length > 0 ? model.context_length : 8192
    // Capped at 8192: longer context makes every reply slower on a phone.
    ctx = Math.min(ctx, modelMax, 8192)
    ctx = Math.max(roundDown(ctx, 1024), 2048)

    return { ...current, context_length: ctx, threads, batch, gpu_layers: 0 }
}

export const makePlan = (
    model: AutoModel,
    current: LlamaConfig,
    currentSampler: SamplerConfigData
): AutoPlan => {
    const totalMemory = readMemory()
    const family = getFamily(model.architecture)
    const preset = presets[family]
    // Start from the sampler preset in use, so length limits and other fields stay as they are.
    const data = { ...currentSampler } as Record<string, unknown>
    Object.entries(preset.values).forEach(([key, value]) => {
        data[key] = value
    })
    return {
        deviceLabel: [Device.brand, Device.modelName].filter(Boolean).join(' ') || 'Unknown device',
        ramGB: totalMemory > 0 ? Math.round((totalMemory / GB) * 10) / 10 : 0,
        model,
        family,
        next: computeConfig(current, model, totalMemory),
        samplerName: preset.name,
        samplerData: data as unknown as SamplerConfigData,
    }
}

export const describePlan = (plan: AutoPlan, current: LlamaConfig): string => {
    const line = (label: string, from: number, to: number) =>
        label + ': ' + (from === to ? String(to) + ' (เท่าเดิม)' : String(from) + ' → ' + String(to))
    return [
        'เครื่อง: ' + plan.deviceLabel + (plan.ramGB > 0 ? ' (RAM ' + plan.ramGB + ' GB)' : ''),
        'โมเดล: ' + plan.model.name + ' [' + plan.model.architecture + ']',
        '',
        line('Context', current.context_length, plan.next.context_length),
        line('Threads', current.threads, plan.next.threads),
        line('Batch', current.batch, plan.next.batch),
        line('GPU Layers', current.gpu_layers, plan.next.gpu_layers),
        '',
        'Sampler: สร้างพรีเซ็ต "' + plan.samplerName + '" แล้วเลือกใช้ (พรีเซ็ตเดิมไม่ถูกแก้)',
        '',
        'ค่า Context/Threads/Batch จะมีผลตอนโหลดโมเดลครั้งถัดไป ถ้าโหลดอยู่ให้ Unload แล้วโหลดใหม่',
    ].join('\n')
}
`,
    'lib/autoconfig/AutoConfigBar.tsx': String.raw`import { Alert, Pressable, Text, useColorScheme, View } from 'react-native'

import { Llama } from '@lib/engine/Local/LlamaLocal'
import { Logger } from '@lib/state/Logger'
import { getCurrentSampler, useSamplerStore } from '@lib/state/samplerStore'

import { AutoModel, AutoPlan, describePlan, makePlan } from './plan'

const applyPlan = (plan: AutoPlan) => {
    Llama.useLlamaPreferencesStore.getState().setConfiguration(plan.next)

    const store = useSamplerStore.getState()
    const existing = store.configList.find((item) => item.name === plan.samplerName)
    if (existing) {
        store.setCurrentConfig(existing.id)
        useSamplerStore
            .getState()
            .updateCurrentConfig({ ...existing, data: plan.samplerData })
    } else {
        store.addSamplerConfig({ name: plan.samplerName, data: plan.samplerData })
    }
    Logger.infoToast('ตั้งค่าอัตโนมัติเรียบร้อย')
}

export default function AutoConfigBar() {
    const dark = useColorScheme() === 'dark'
    const loaded = Llama.useLlamaModelStore((state) => state.model)
    const last = Llama.useLlamaPreferencesStore((state) => state.lastModel)
    const source = loaded ?? last

    const onPress = () => {
        if (!source) {
            Alert.alert(
                'ตั้งค่าอัตโนมัติ',
                'ยังไม่มีโมเดลให้อ้างอิง กรุณานำเข้าและโหลดโมเดลก่อน แล้วกดปุ่มนี้อีกครั้ง'
            )
            return
        }
        const model: AutoModel = {
            name: source.name ?? '',
            architecture: source.architecture ?? '',
            file_size: source.file_size ?? 0,
            context_length: source.context_length ?? 0,
        }
        const current = Llama.useLlamaPreferencesStore.getState().config
        const plan = makePlan(model, current, getCurrentSampler())
        Alert.alert('ตั้งค่าอัตโนมัติ', describePlan(plan, current), [
            { text: 'ยกเลิก', style: 'cancel' },
            { text: 'ใช้ค่านี้', onPress: () => applyPlan(plan) },
        ])
    }

    return (
        <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
            <Pressable
                onPress={onPress}
                style={{
                    paddingVertical: 10,
                    borderRadius: 10,
                    alignItems: 'center',
                    backgroundColor: dark ? '#3a3f4b' : '#e3e6ee',
                }}>
                <Text style={{ color: dark ? '#ffffff' : '#111111', fontWeight: '600' }}>
                    ตั้งค่าอัตโนมัติตามเครื่องและโมเดล
                </Text>
            </Pressable>
        </View>
    )
}
`,
    'app/models.tsx': String.raw`import ModelManagerScreen from '@screens/ModelManagerScreen'
import { View } from 'react-native'

import AutoConfigBar from '@lib/autoconfig/AutoConfigBar'

export default function ModelsRoute() {
    return (
        <View style={{ flex: 1 }}>
            <AutoConfigBar />
            <View style={{ flex: 1 }}>
                <ModelManagerScreen />
            </View>
        </View>
    )
}
`,
}

// Safety check: only overwrite app/models.tsx if it is still the tiny wrapper we expect.
const modelsPath = path.join(root, 'app/models.tsx')
const original = fs.readFileSync(modelsPath, 'utf8')
if (!original.includes('ModelManagerScreen') || original.length > 400) {
    throw new Error('app/models.tsx is not what we expected, refusing to overwrite')
}

for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
    console.log('wrote ' + rel)
}
