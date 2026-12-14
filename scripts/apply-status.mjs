// Adds status bars (per chat), the status prompt, tag handling and the trait randomizer to ChatterUI.
// Usage: node scripts/apply-status.mjs <path-to-upstream>
// Every patch below must match exactly once, otherwise the build stops with a clear message.
import fs from 'node:fs'
import path from 'node:path'

const root = process.argv[2]
if (!root) throw new Error('usage: node apply-status.mjs <upstream dir>')

const files = {
    'lib/status/store.ts': String.raw`import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { createMMKVStorage } from '@lib/storage/MMKV'

export const STATUS_KEYS = [
    'affection',
    'trust',
    'shyness',
    'boldness',
    'desire',
    'comfort',
    'arousal',
] as const

export type StatusKey = (typeof STATUS_KEYS)[number]
export type StatusValues = Record<StatusKey, number>

export const STATUS_TH: Record<StatusKey, string> = {
    affection: 'สนิท',
    trust: 'ไว้ใจ',
    shyness: 'เขิน',
    boldness: 'กล้า',
    desire: 'ปรารถนา',
    comfort: 'สบายใจ',
    arousal: 'เงี่ยน',
}

const TH_TO_KEY: Record<string, StatusKey> = {
    สนิท: 'affection',
    ไว้ใจ: 'trust',
    เขิน: 'shyness',
    กล้า: 'boldness',
    ปรารถนา: 'desire',
    สบายใจ: 'comfort',
    เงี่ยน: 'arousal',
}

export const DEFAULT_VALUES: StatusValues = {
    affection: 0,
    trust: 0,
    shyness: 30,
    boldness: 30,
    desire: 0,
    comfort: 40,
    arousal: 0,
}

export type Persona = { traits: string[]; base: Partial<StatusValues> }
type Room = { values: StatusValues; history: StatusValues[] }

export const clampValue = (n: number) => Math.max(0, Math.min(100, Math.round(n)))

export const levelWord = (v: number) => (v >= 67 ? 'สูง' : v >= 34 ? 'กลาง' : 'ต่ำ')

export const initialValues = (persona?: Persona): StatusValues => ({
    ...DEFAULT_VALUES,
    ...(persona?.base ?? {}),
})

type StatusStore = {
    personas: Record<string, Persona>
    rooms: Record<string, Room>
    setPersona: (characterId: number | string, persona: Persona) => void
    ensureRoom: (chatId: number | string, characterId?: number | string) => void
    adjust: (
        chatId: number | string,
        key: StatusKey,
        delta: number,
        characterId?: number | string
    ) => void
    undo: (chatId: number | string) => void
    reset: (chatId: number | string, characterId?: number | string) => void
}

const newRoom = (personas: Record<string, Persona>, characterId?: number | string): Room => ({
    values: initialValues(characterId === undefined ? undefined : personas[String(characterId)]),
    history: [],
})

export const useStatusStore = create<StatusStore>()(
    persist(
        (set, get) => ({
            personas: {},
            rooms: {},

            setPersona: (characterId, persona) => {
                set({ personas: { ...get().personas, [String(characterId)]: persona } })
            },

            ensureRoom: (chatId, characterId) => {
                const state = get()
                const key = String(chatId)
                if (state.rooms[key]) return
                set({ rooms: { ...state.rooms, [key]: newRoom(state.personas, characterId) } })
            },

            adjust: (chatId, key, delta, characterId) => {
                const state = get()
                const chatKey = String(chatId)
                const room = state.rooms[chatKey] ?? newRoom(state.personas, characterId)
                const next = clampValue(room.values[key] + delta)
                if (next === room.values[key]) return
                set({
                    rooms: {
                        ...state.rooms,
                        [chatKey]: {
                            values: { ...room.values, [key]: next },
                            history: [...room.history.slice(-19), room.values],
                        },
                    },
                })
            },

            undo: (chatId) => {
                const state = get()
                const chatKey = String(chatId)
                const room = state.rooms[chatKey]
                if (!room || room.history.length === 0) return
                set({
                    rooms: {
                        ...state.rooms,
                        [chatKey]: {
                            values: room.history[room.history.length - 1],
                            history: room.history.slice(0, -1),
                        },
                    },
                })
            },

            reset: (chatId, characterId) => {
                const state = get()
                const chatKey = String(chatId)
                const room = state.rooms[chatKey]
                const fresh = newRoom(state.personas, characterId)
                set({
                    rooms: {
                        ...state.rooms,
                        [chatKey]: {
                            values: fresh.values,
                            history: room ? [...room.history.slice(-19), room.values] : [],
                        },
                    },
                })
            },
        }),
        {
            name: 'status-bars-v1',
            version: 1,
            storage: createMMKVStorage(),
            partialize: (state) => ({ personas: state.personas, rooms: state.rooms }),
        }
    )
)

// Removes status tags like <<สนิท+2|เขิน-1>>, including a tag cut off by the token limit.
export const stripStatusTags = (text: string): string =>
    String(text ?? '')
        .replace(/<<[^<>]*>>/g, '')
        .replace(/<<[^<>]*$/, '')
        .trimEnd()

const applyPayload = (chatKey: string, payload: string) => {
    if (!payload.trim() || payload.includes('ไม่เปลี่ยน')) return
    const state = useStatusStore.getState()
    const room = state.rooms[chatKey] ?? { values: { ...DEFAULT_VALUES }, history: [] }
    const nextValues: StatusValues = { ...room.values }
    let positiveTotal = 0
    let changed = false
    for (const part of payload.split('|')) {
        const m = part.trim().match(/^([^\s+\-0-9]+)\s*([+-])\s*(\d+)$/)
        if (!m) continue
        const key = TH_TO_KEY[m[1]]
        if (!key) continue
        const sign = m[2] === '-' ? -1 : 1
        let amount = Math.min(10, parseInt(m[3], 10))
        if (sign > 0) {
            amount = Math.min(amount, Math.max(0, 15 - positiveTotal))
            positiveTotal += amount
        }
        const updated = clampValue(nextValues[key] + sign * amount)
        if (updated !== nextValues[key]) {
            nextValues[key] = updated
            changed = true
        }
    }
    if (!changed) return
    useStatusStore.setState({
        rooms: {
            ...state.rooms,
            [chatKey]: { values: nextValues, history: [...room.history.slice(-19), room.values] },
        },
    })
}

// Called when a reply is saved: applies the status tag (if any) and returns the clean text.
export const processStatusReply = (chatId: number | string, text: string): string => {
    try {
        const match = String(text ?? '').match(/<<([^<>]*)>>/)
        if (match) applyPayload(String(chatId), match[1])
    } catch {
        // A broken tag must never block saving the reply.
    }
    return stripStatusTags(text)
}

export const buildStatusPrompt = (
    chatId: number | string,
    characterName: string,
    characterId?: number | string
): string => {
    const state = useStatusStore.getState()
    const persona = characterId === undefined ? undefined : state.personas[String(characterId)]
    const values = state.rooms[String(chatId)]?.values ?? initialValues(persona)
    const line = STATUS_KEYS.map((k) => STATUS_TH[k] + ':' + levelWord(values[k])).join(' | ')
    const traits =
        persona && persona.traits.length > 0
            ? 'นิสัย ' + persona.traits.join(', ') + ' (ปฏิเสธได้)'
            : 'ปฏิเสธได้'
    return [
        '[สถานะของ ' + characterName + ': ' + line + ' | ' + traits + ']',
        '[ปรารถนา=ใจชอบ, เงี่ยน=อารมณ์ทางกาย, สบายใจ=ตัวคุมจังหวะ ให้แสดงออกสอดคล้องกับระดับสถานะ]',
        '[ท้ายคำตอบทุกครั้งใส่แท็กปรับสถานะในบรรทัดสุดท้าย เช่น <<สนิท+2|เขิน-1>> (ค่าละ 1-5 แต้ม) หรือ <<ไม่เปลี่ยน>> ห้ามอธิบายแท็ก]',
    ].join('\n')
}
`,
    'lib/status/dataSource.ts': String.raw`import type { DataSource } from '@lib/engine/DataSources/types'
import { Characters } from '@lib/state/characters'

import { buildStatusPrompt, useStatusStore } from './store'

// Adds the current status line (and the tag instruction) to the system prompt of every generation.
export const createStatusDataSource = (chatId: number): DataSource =>
    ({
        name: 'status-bars',
        priority: 50,
        tokenBudget: 0,
        retrieve: async (params: { tokenizer: (text: string) => Promise<number> | number }) => {
            const characterId = Characters.useCharacterState.getState().id
            const characterName = Characters.useCharacterState.getState().card?.name ?? 'ตัวละคร'
            useStatusStore.getState().ensureRoom(chatId, characterId)
            const content = buildStatusPrompt(chatId, characterName, characterId)
            const tokenLength = await params.tokenizer(content)
            return [
                {
                    content: content,
                    tokenLength: tokenLength,
                    source: 'status-bars',
                    position: { type: 'relative', location: 'afterSystem' },
                },
            ]
        },
    }) as unknown as DataSource
`,
    'lib/status/StatusPanel.tsx': String.raw`import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import { Characters } from '@lib/state/characters'
import { useChatState } from '@lib/state/chat/state'

import {
    initialValues,
    levelWord,
    STATUS_KEYS,
    STATUS_TH,
    useStatusStore,
    type StatusKey,
} from './store'

const STEP = 5

const Panel = ({ chatId, characterId }: { chatId: number; characterId?: number }) => {
    const [open, setOpen] = useState(false)
    const room = useStatusStore((s) => s.rooms[String(chatId)])
    const persona = useStatusStore((s) =>
        characterId === undefined ? undefined : s.personas[String(characterId)]
    )
    const adjust = useStatusStore((s) => s.adjust)
    const undo = useStatusStore((s) => s.undo)
    const reset = useStatusStore((s) => s.reset)
    const ensureRoom = useStatusStore((s) => s.ensureRoom)

    useEffect(() => {
        ensureRoom(chatId, characterId)
    }, [chatId, characterId, ensureRoom])

    const values = room?.values ?? initialValues(persona)
    const canUndo = (room?.history.length ?? 0) > 0

    const stepButton = (key: StatusKey, delta: number, label: string) => (
        <Pressable
            onPress={() => adjust(chatId, key, delta, characterId)}
            hitSlop={8}
            style={{
                width: 30,
                height: 26,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: delta > 0 ? '#14532d' : '#7f1d1d',
            }}>
            <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '700' }}>{label}</Text>
        </Pressable>
    )

    return (
        <View
            pointerEvents="box-none"
            style={{
                position: 'absolute',
                top: 6,
                left: 0,
                right: 0,
                zIndex: 50,
                alignItems: 'flex-end',
                paddingHorizontal: 8,
            }}>
            <Pressable
                onPress={() => setOpen((v) => !v)}
                style={{
                    paddingHorizontal: 12,
                    paddingVertical: 5,
                    borderRadius: 14,
                    backgroundColor: '#1b1c26',
                    opacity: 0.92,
                }}>
                <Text style={{ color: '#ffffff', fontSize: 12, fontWeight: '700' }}>
                    {'สถานะ ' + (open ? '▲' : '▼')}
                </Text>
            </Pressable>
            {open && (
                <View
                    style={{
                        marginTop: 6,
                        width: '100%',
                        padding: 10,
                        borderRadius: 12,
                        backgroundColor: '#14151f',
                        opacity: 0.97,
                        gap: 6,
                    }}>
                    {STATUS_KEYS.map((key) => {
                        const v = values[key]
                        return (
                            <View
                                key={key}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Text style={{ color: '#f9fafb', fontSize: 12, width: 92 }}>
                                    {STATUS_TH[key] + ' ' + v + ' (' + levelWord(v) + ')'}
                                </Text>
                                <View
                                    style={{
                                        flex: 1,
                                        height: 8,
                                        borderRadius: 4,
                                        flexDirection: 'row',
                                        overflow: 'hidden',
                                        backgroundColor: '#374151',
                                    }}>
                                    <View style={{ flex: v, backgroundColor: '#818cf8' }} />
                                    <View style={{ flex: 100 - v }} />
                                </View>
                                {stepButton(key, -STEP, '-')}
                                {stepButton(key, STEP, '+')}
                            </View>
                        )
                    })}
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                        <Pressable
                            onPress={() => undo(chatId)}
                            disabled={!canUndo}
                            style={{
                                flex: 1,
                                paddingVertical: 7,
                                borderRadius: 8,
                                alignItems: 'center',
                                backgroundColor: '#374151',
                                opacity: canUndo ? 1 : 0.4,
                            }}>
                            <Text style={{ color: '#ffffff', fontSize: 12 }}>ย้อนกลับ</Text>
                        </Pressable>
                        <Pressable
                            onPress={() => reset(chatId, characterId)}
                            style={{
                                flex: 1,
                                paddingVertical: 7,
                                borderRadius: 8,
                                alignItems: 'center',
                                backgroundColor: '#374151',
                            }}>
                            <Text style={{ color: '#ffffff', fontSize: 12 }}>รีเซ็ตสถานะ</Text>
                        </Pressable>
                    </View>
                </View>
            )}
        </View>
    )
}

export default function StatusPanel() {
    const chatId = useChatState((state) => state.id)
    const characterId = Characters.useCharacterState((state) => state.id)
    if (chatId === undefined) return null
    return <Panel chatId={chatId} characterId={characterId} />
}
`,
    'lib/status/TraitRandomizer.tsx': String.raw`import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import type { CharacterCard } from '@lib/state/characters'

import {
    clampValue,
    DEFAULT_VALUES,
    STATUS_KEYS,
    useStatusStore,
    type StatusValues,
} from './store'

type Trait = { label: string; nsfw?: boolean; bias: Partial<StatusValues> }

const POOL: Trait[] = [
    { label: 'ขี้อ้อน', bias: { affection: 15, comfort: 10 } },
    { label: 'ปากแข็งใจอ่อน', bias: { shyness: 25, desire: 10, comfort: -5 } },
    { label: 'ขี้หึง', bias: { affection: 10, trust: -10 } },
    { label: 'ชอบแกล้ง', bias: { boldness: 20, comfort: 10 } },
    { label: 'ชอบเป็นฝ่ายนำ', bias: { boldness: 25, desire: 15 } },
    { label: 'ชอบให้อีกฝ่ายนำ', bias: { shyness: 15, comfort: 10 } },
    { label: 'ขี้อายแต่ลึกๆ กล้า', bias: { shyness: 20, boldness: 15 } },
    { label: 'ยั่วยวนเปิดเผย', nsfw: true, bias: { desire: 25, arousal: 20, boldness: 15 } },
    {
        label: 'เขินง่ายแต่ใฝ่รู้เรื่องบนเตียง',
        nsfw: true,
        bias: { shyness: 25, desire: 20, arousal: 10 },
    },
    {
        label: 'เร่าร้อนตามอารมณ์เมื่อสบายใจ',
        nsfw: true,
        bias: { desire: 20, arousal: 25, comfort: 15 },
    },
]

const MARK = /\n?\[นิสัยเริ่มต้น:[^\]]*\]/g
const rand = (n: number) => Math.floor(Math.random() * n)

type Props = {
    characterId: number
    card: CharacterCard
    onChange: (card: CharacterCard) => void
}

export default function TraitRandomizer({ characterId, card, onChange }: Props) {
    const [includeNsfw, setIncludeNsfw] = useState(true)
    const persona = useStatusStore((s) => s.personas[String(characterId)])
    const setPersona = useStatusStore((s) => s.setPersona)

    const randomize = () => {
        const pool = POOL.filter((t) => includeNsfw || !t.nsfw)
        const picked = [...pool].sort(() => Math.random() - 0.5).slice(0, rand(2) + 1)
        const base: StatusValues = {
            ...DEFAULT_VALUES,
            shyness: 25 + rand(25),
            boldness: 25 + rand(25),
            comfort: 35 + rand(20),
        }
        picked.forEach((trait) => {
            STATUS_KEYS.forEach((key) => {
                const delta = trait.bias[key]
                if (typeof delta === 'number') base[key] = clampValue(base[key] + delta)
            })
        })
        const labels = picked.map((t) => t.label)
        setPersona(characterId, { traits: labels, base: base })
        const line = '[นิสัยเริ่มต้น: ' + labels.join(', ') + ' (ปฏิเสธได้)]'
        const cleaned = String(card.description ?? '')
            .replace(MARK, '')
            .trimEnd()
        onChange({ ...card, description: cleaned ? cleaned + '\n' + line : line })
    }

    return (
        <View
            style={{
                marginHorizontal: 16,
                padding: 12,
                borderRadius: 10,
                backgroundColor: '#1b1c26',
                gap: 8,
            }}>
            <View
                style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                }}>
                <Text style={{ color: '#f9fafb', fontSize: 13, fontWeight: '700' }}>
                    สุ่มนิสัยเริ่มต้น
                </Text>
                <Pressable
                    onPress={() => setIncludeNsfw((v) => !v)}
                    style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: includeNsfw ? '#7c2d12' : '#334155',
                    }}>
                    <Text style={{ color: '#ffffff', fontSize: 11 }}>
                        {includeNsfw ? 'รวม NSFW: เปิด' : 'รวม NSFW: ปิด'}
                    </Text>
                </Pressable>
            </View>
            <Pressable
                onPress={randomize}
                style={{
                    paddingVertical: 9,
                    borderRadius: 8,
                    alignItems: 'center',
                    backgroundColor: '#4f46e5',
                }}>
                <Text style={{ color: '#ffffff', fontSize: 12, fontWeight: '700' }}>สุ่มนิสัย</Text>
            </Pressable>
            <Text style={{ color: '#cbd5e1', fontSize: 12 }}>
                {persona && persona.traits.length > 0
                    ? 'นิสัยที่สุ่มได้: ' +
                      persona.traits.join(', ') +
                      ' (บันทึกที่ท้าย Description แล้ว กด Save เพื่อเก็บ)'
                    : 'แตะ "สุ่มนิสัย" เพื่อสุ่มนิสัยและค่าสเตตัสเริ่มต้นให้ตัวละครนี้'}
            </Text>
        </View>
    )
}
`,
    'app/chat.tsx': String.raw`import ChatScreen from '@screens/ChatScreen'
import { View } from 'react-native'

import StatusPanel from '@lib/status/StatusPanel'

export default function ChatRoute() {
    return (
        <View style={{ flex: 1 }}>
            <ChatScreen />
            <StatusPanel />
        </View>
    )
}
`,
}

const patches = {
    'lib/engine/generation/inputs.ts': [
        [
            "import { getDataSources } from '../DataSources'\n",
            "import { getDataSources } from '../DataSources'\nimport { createStatusDataSource } from '@lib/status/dataSource'\n",
        ],
        [
            ': getDataSources(chatId, { macros, tokenizer })',
            ': getDataSources(chatId, { macros, tokenizer }).then((list) => [\n                  ...list,\n                  createStatusDataSource(chatId),\n              ])',
        ],
    ],
    'lib/engine/generation/lifecycle.ts': [
        [
            "import { mmkv } from '@lib/storage/MMKV'\n",
            "import { mmkv } from '@lib/storage/MMKV'\nimport { processStatusReply, stripStatusTags } from '@lib/status/store'\n",
        ],
        [
            'updateSwipe(generation.swipeId, generation.text, {',
            'updateSwipe(generation.swipeId, processStatusReply(generation.chatId, generation.text), {',
        ],
        ['text: generation.text,', 'text: stripStatusTags(generation.text),'],
    ],
    'screens/CharacterEditorScreen.tsx': [
        [
            "import { Theme } from '@lib/theme/ThemeManager'\n",
            "import { Theme } from '@lib/theme/ThemeManager'\nimport TraitRandomizer from '@lib/status/TraitRandomizer'\n",
        ],
        [
            'contentContainerStyle={{ rowGap: 8, paddingBottom: 24 }}>',
            'contentContainerStyle={{ rowGap: 8, paddingBottom: 24 }}>\n                        <TraitRandomizer\n                            characterId={characterId}\n                            card={cardDraft}\n                            onChange={updateCardDraft}\n                        />',
        ],
    ],
}

const countOf = (text, part) => text.split(part).length - 1

// Check everything first, then write, so a mismatch never leaves a half-patched tree.
const chatPath = path.join(root, 'app/chat.tsx')
const chatOriginal = fs.readFileSync(chatPath, 'utf8')
if (!chatOriginal.includes('ChatScreen') || chatOriginal.length > 400) {
    throw new Error('app/chat.tsx is not the tiny wrapper we expect, refusing to overwrite')
}

const patched = {}
for (const [rel, list] of Object.entries(patches)) {
    let text = fs.readFileSync(path.join(root, rel), 'utf8')
    for (const [from, to] of list) {
        const n = countOf(text, from)
        if (n !== 1) {
            throw new Error('patch target found ' + n + ' times (need exactly 1) in ' + rel + ': ' + from.slice(0, 70))
        }
        text = text.replace(from, () => to)
    }
    patched[rel] = text
}

for (const [rel, text] of Object.entries(patched)) {
    fs.writeFileSync(path.join(root, rel), text)
    console.log('patched ' + rel)
}
for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
    console.log('wrote ' + rel)
}
