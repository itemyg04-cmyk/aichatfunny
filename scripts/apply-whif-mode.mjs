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

// 1) ตัวคำนวณ Context อัตโนมัติตามจำนวนตัวละครในฉาก
writeUpstreamFile(
    'lib/utils/castContextScaler.ts',
    `export type CastContextResult = {
    totalCharacters: number
    recommendedContext: number
    note: string
}

export function computeCastContext(params: {
    guestCount: number
    currentContext?: number
    modelMaxContext?: number
    ramMb?: number
}): CastContextResult {
    const guestCount = Math.max(0, Math.floor(params.guestCount || 0))
    const totalCharacters = 1 + guestCount
    const ramMb = params.ramMb ?? 8192
    const safeCapByRam = ramMb >= 10000 ? 8192 : ramMb >= 7000 ? 4096 : 2048
    const modelCap =
        params.modelMaxContext && params.modelMaxContext > 0
            ? params.modelMaxContext
            : safeCapByRam
    const maxAllowed = Math.min(safeCapByRam, modelCap)

    const baseCtx = params.currentContext && params.currentContext > 0 ? params.currentContext : 2048
    const scaled = baseCtx + guestCount * 1024
    const recommendedContext = Math.max(1024, Math.min(maxAllowed, scaled))

    return {
        totalCharacters,
        recommendedContext,
        note:
            guestCount === 0
                ? \`แชทเดี่ยว (1 ตัวละคร) -> Context \${recommendedContext}\`
                : \`ร่วมฉาก \${totalCharacters} ตัวละคร (ตัวหลัก + เสริม \${guestCount}) -> แนะนำ Context \${recommendedContext}\`,
    }
}
`
)

// 2) Store หลักของโหมด Whif AI (สเตตัส 7 ค่า + สุ่มนิสัย + ดึงตัวละครร่วมฉาก + ประกอบ Prompt)
writeUpstreamFile(
    'lib/state/whifCastStore.ts',
    `import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { Storage } from '@lib/constants/storageKeys'
import { createMMKVStorage } from '@lib/storage/MMKV'

export const WHIF_STATUS_KEYS = [
    'affection',
    'trust',
    'shyness',
    'boldness',
    'desire',
    'comfort',
    'arousal',
] as const

export type WhifStatusKey = (typeof WHIF_STATUS_KEYS)[number]
export type WhifStatusMap = Record<WhifStatusKey, number>

export const WHIF_STATUS_TH: Record<WhifStatusKey, string> = {
    affection: 'สนิท',
    trust: 'ไว้ใจ',
    shyness: 'เขิน',
    boldness: 'กล้า',
    desire: 'ปรารถนา',
    comfort: 'สบายใจ',
    arousal: 'เงี่ยน',
}

export const WHIF_TRAIT_POOL: { label: string; nsfw?: boolean; bias: Partial<WhifStatusMap> }[] = [
    { label: 'ขี้อ้อน', bias: { affection: 15, comfort: 10 } },
    { label: 'ปากแข็งใจอ่อน', bias: { shyness: 25, desire: 10, comfort: -5 } },
    { label: 'ขี้หึง', bias: { affection: 10, trust: -10 } },
    { label: 'ชอบแกล้ง', bias: { boldness: 20, comfort: 10 } },
    { label: 'ชอบเป็นฝ่ายนำ', bias: { boldness: 25, desire: 15 } },
    { label: 'ชอบให้อีกฝ่ายนำ', bias: { shyness: 15, comfort: 10 } },
    { label: 'ขี้อายแต่ลึกๆ กล้า', bias: { shyness: 20, boldness: 15 } },
    { label: 'ยั่วยวนเปิดเผย (NSFW)', nsfw: true, bias: { desire: 25, arousal: 20, boldness: 15 } },
    { label: 'เขินง่ายแต่ใฝ่รู้เรื่องบนเตียง (NSFW)', nsfw: true, bias: { shyness: 25, desire: 20, arousal: 10 } },
    { label: 'เร่าร้อนตามอารมณ์เมื่อสบายใจ (NSFW)', nsfw: true, bias: { desire: 20, arousal: 25, comfort: 15 } },
]

export type CharacterPersonaCard = {
    id: string
    name: string
    traits: string[]
    canRefuse: boolean
    baseValues: WhifStatusMap
}

export type WhifRoomState = {
    chatId: string
    mainCharacterName: string
    guestCharacterIds: string[]
    values: WhifStatusMap
    history: WhifStatusMap[]
    persona?: CharacterPersonaCard
}

type WhifCastStore = {
    personas: Record<string, CharacterPersonaCard>
    rooms: Record<string, WhifRoomState>
    registerOrRandomizePersona: (id: string, name?: string, includeNsfw?: boolean) => CharacterPersonaCard
    ensureRoom: (chatId: string, mainCharacterId?: string, mainCharacterName?: string) => WhifRoomState
    toggleGuestCharacter: (chatId: string, guestId: string, guestName?: string) => void
    adjustStatus: (chatId: string, key: WhifStatusKey, delta: number) => void
    undoStatus: (chatId: string) => void
    applyModelTagDelta: (chatId: string, rawText: string) => string
    buildScenePrompt: (chatId: string) => string
}

function clamp100(n: number) {
    return Math.max(0, Math.min(100, Math.round(n)))
}

export function levelWordTh(v: number): 'ต่ำ' | 'กลาง' | 'สูง' {
    if (v >= 67) return 'สูง'
    if (v >= 34) return 'กลาง'
    return 'ต่ำ'
}

function defaultValues(base?: Partial<WhifStatusMap>): WhifStatusMap {
    return {
        affection: 0,
        trust: 0,
        shyness: 30,
        boldness: 30,
        desire: 0,
        comfort: 40,
        arousal: 0,
        ...(base ?? {}),
    }
}

export const useWhifCastStore = create<WhifCastStore>()(
    persist(
        (set, get) => ({
            personas: {},
            rooms: {},

            registerOrRandomizePersona: (id, name = 'ตัวละคร', includeNsfw = true) => {
                const pool = WHIF_TRAIT_POOL.filter((t) => includeNsfw || !t.nsfw)
                const count = Math.random() < 0.5 ? 1 : 2
                const picked = [...pool].sort(() => Math.random() - 0.5).slice(0, count)
                const traits = picked.map((p) => p.label)

                const baseValues: WhifStatusMap = {
                    affection: 0,
                    trust: 0,
                    shyness: 25 + Math.floor(Math.random() * 25),
                    boldness: 25 + Math.floor(Math.random() * 25),
                    desire: 0,
                    comfort: 35 + Math.floor(Math.random() * 20),
                    arousal: 0,
                }

                for (const item of picked) {
                    for (const k of WHIF_STATUS_KEYS) {
                        if (typeof item.bias[k] === 'number') {
                            baseValues[k] = clamp100(baseValues[k] + (item.bias[k] ?? 0))
                        }
                    }
                }

                const existing = get().personas[id]
                const card: CharacterPersonaCard = {
                    id,
                    name: name || existing?.name || 'ตัวละคร',
                    traits,
                    canRefuse: true,
                    baseValues,
                }

                set((s) => ({
                    personas: { ...s.personas, [id]: card },
                }))
                return card
            },

            ensureRoom: (chatId, mainCharacterId = 'main', mainCharacterName = 'ตัวละครหลัก') => {
                const safeChat = chatId || 'default-room'
                const existing = get().rooms[safeChat]
                if (existing) return existing

                const persona = get().personas[mainCharacterId]
                const room: WhifRoomState = {
                    chatId: safeChat,
                    mainCharacterName,
                    guestCharacterIds: [],
                    values: defaultValues(persona?.baseValues),
                    history: [],
                    persona,
                }

                set((s) => ({
                    rooms: { ...s.rooms, [safeChat]: room },
                }))
                return room
            },

            toggleGuestCharacter: (chatId, guestId, guestName) => {
                const safeChat = chatId || 'default-room'
                const room = get().ensureRoom(safeChat)
                if (guestName && !get().personas[guestId]) {
                    get().registerOrRandomizePersona(guestId, guestName, true)
                }
                const exists = room.guestCharacterIds.includes(guestId)
                const nextGuests = exists
                    ? room.guestCharacterIds.filter((x) => x !== guestId)
                    : [...room.guestCharacterIds, guestId]

                set((s) => ({
                    rooms: {
                        ...s.rooms,
                        [safeChat]: {
                            ...room,
                            guestCharacterIds: nextGuests,
                        },
                    },
                }))
            },

            adjustStatus: (chatId, key, delta) => {
                const safeChat = chatId || 'default-room'
                const room = get().ensureRoom(safeChat)
                const nextVal = clamp100(room.values[key] + delta)
                if (nextVal === room.values[key]) return

                set((s) => ({
                    rooms: {
                        ...s.rooms,
                        [safeChat]: {
                            ...room,
                            history: [...room.history.slice(-19), { ...room.values }],
                            values: { ...room.values, [key]: nextVal },
                        },
                    },
                }))
            },

            undoStatus: (chatId) => {
                const safeChat = chatId || 'default-room'
                const room = get().rooms[safeChat]
                if (!room || room.history.length === 0) return
                const prev = room.history[room.history.length - 1]

                set((s) => ({
                    rooms: {
                        ...s.rooms,
                        [safeChat]: {
                            ...room,
                            values: prev,
                            history: room.history.slice(0, -1),
                        },
                    },
                }))
            },

            applyModelTagDelta: (chatId, rawText) => {
                const safeChat = chatId || 'default-room'
                const match = rawText.match(/<<([^>]+)>>/)
                const cleanText = rawText.replace(/<<[^>]+>>/g, '').trim()
                if (!match) return cleanText

                const payload = match[1].trim()
                if (!payload || payload.includes('ไม่เปลี่ยน')) return cleanText

                const room = get().ensureRoom(safeChat)
                const nextValues: WhifStatusMap = { ...room.values }
                const thMap: Record<string, WhifStatusKey> = {
                    สนิท: 'affection',
                    ไว้ใจ: 'trust',
                    เขิน: 'shyness',
                    กล้า: 'boldness',
                    ปรารถนา: 'desire',
                    สบายใจ: 'comfort',
                    เงี่ยน: 'arousal',
                }

                let posSum = 0
                for (const part of payload.split('|')) {
                    const m = part.trim().match(/^([^\s+-]+)\s*([+-])\s*(\d+)$/)
                    if (!m) continue
                    const key = thMap[m[1]]
                    if (!key) continue
                    const sign = m[2] === '-' ? -1 : 1
                    let mag = Math.min(10, Math.max(0, parseInt(m[3], 10)))
                    if (sign > 0) {
                        const rem = Math.max(0, 15 - posSum)
                        mag = Math.min(mag, rem)
                        posSum += mag
                    }
                    nextValues[key] = clamp100(nextValues[key] + sign * mag)
                }

                set((s) => ({
                    rooms: {
                        ...s.rooms,
                        [safeChat]: {
                            ...room,
                            history: [...room.history.slice(-19), { ...room.values }],
                            values: nextValues,
                        },
                    },
                }))

                return cleanText
            },

            buildScenePrompt: (chatId) => {
                const safeChat = chatId || 'default-room'
                const room = get().ensureRoom(safeChat)
                const v = room.values
                const statusLine = WHIF_STATUS_KEYS.map(
                    (k) => \`\${WHIF_STATUS_TH[k]}:\${levelWordTh(v[k])}\`
                ).join(' | ')

                const mainTraits = room.persona?.traits?.length
                    ? \`นิสัย \${room.persona.traits.join(', ')} (ปฏิเสธได้)\`
                    : 'ปฏิเสธได้'

                const guests = room.guestCharacterIds
                    .map((gid) => {
                        const gp = get().personas[gid]
                        if (!gp) return gid
                        return \`\${gp.name} [นิสัย: \${gp.traits.join(', ') || 'ทั่วไป'}]\`
                    })

                const castLine =
                    guests.length > 0
                        ? \`ตัวละครในฉาก: \${room.mainCharacterName} (หลัก) + \${guests.join(' / ')} (ร่วมฉาก — แยกบทพูดชัดเจน)\`
                        : \`ตัวละครในฉาก: \${room.mainCharacterName} (หลัก)\`

                return [
                    \`[\${castLine}]\`,
                    \`[สถานะ \${room.mainCharacterName}: \${statusLine} | \${mainTraits}]\`,
                    \`[ปรารถนา=ใจชอบ, เงี่ยน=อารมณ์ทางกาย, สบายใจ=ตัวคุมจังหวะ | ท้ายคำตอบใส่ <<ชื่อค่า+1..3|ชื่อค่า-1..3>> หรือ <<ไม่เปลี่ยน>>]\`,
                ].join('\n')
            },
        }),
        {
            name: Storage.CharacterLinks,
            storage: createMMKVStorage(),
            version: 1,
        }
    )
)
`
)

// 3) คอมโพเนนต์แถบสุ่มนิสัยสำหรับหน้าสร้างตัวละคร
writeUpstreamFile(
    'components/views/WhifTraitRandomizer.tsx',
    `import React, { useState } from 'react'
import { Text, TouchableOpacity, View } from 'react-native'

import { useWhifCastStore } from '@lib/state/whifCastStore'

type Props = {
    characterId?: string
    characterName?: string
}

export default function WhifTraitRandomizer({ characterId = 'draft-character', characterName }: Props) {
    const [includeNsfw, setIncludeNsfw] = useState(true)
    const persona = useWhifCastStore((s) => s.personas[characterId])
    const randomize = useWhifCastStore((s) => s.registerOrRandomizePersona)

    const handleRandomize = () => {
        randomize(characterId, characterName || 'ตัวละครใหม่', includeNsfw)
    }

    return (
        <View style={{ marginHorizontal: 16, marginVertical: 8, padding: 12, borderRadius: 10, backgroundColor: '#1b1c26', gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ color: '#f9fafb', fontSize: 13, fontWeight: '700' }}>สุ่มนิสัยเริ่มต้น (Whif Mode)</Text>
                <TouchableOpacity
                    onPress={() => setIncludeNsfw((v) => !v)}
                    style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: includeNsfw ? '#7c2d12' : '#334155' }}>
                    <Text style={{ color: '#fff', fontSize: 11 }}>
                        {includeNsfw ? 'รวม NSFW: เปิด' : 'รวม NSFW: ปิด'}
                    </Text>
                </TouchableOpacity>
            </View>

            <TouchableOpacity
                onPress={handleRandomize}
                style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: '#4f46e5', alignItems: 'center' }}>
                <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>สุ่มนิสัย</Text>
            </TouchableOpacity>

            <Text style={{ color: '#cbd5e1', fontSize: 12 }}>
                {persona?.traits?.length
                    ? \`นิสัยที่สุ่มได้: \${persona.traits.join(', ')} (ปฏิเสธได้)\`
                    : 'ยังไม่ได้สุ่มนิสัย — แตะปุ่ม "สุ่มนิสัย" เพื่อสุ่มค่าเริ่มต้น'}
            </Text>
        </View>
    )
}
`
)

// 4) คอมโพเนนต์แถบสถานะ 7 ค่า + ปุ่มดึงตัวละครเข้าฉาก ในหน้าแชท
writeUpstreamFile(
    'components/views/WhifCastBar.tsx',
    `import React, { useEffect, useState } from 'react'
import { Modal, Text, TouchableOpacity, View } from 'react-native'

import {
    levelWordTh,
    useWhifCastStore,
    WHIF_STATUS_KEYS,
    WHIF_STATUS_TH,
} from '@lib/state/whifCastStore'
import { computeCastContext } from '@lib/utils/castContextScaler'

const SAMPLE_GUESTS = [
    { id: 'guest_friend_1', name: 'เพื่อนสนิทตัวป่วน' },
    { id: 'guest_rival_2', name: 'รุ่นพี่สายยั่ว' },
    { id: 'guest_ally_3', name: 'คนคุ้นเคยสายซัพพอร์ต' },
]

type Props = {
    chatId?: string | number | null
}

export default function WhifCastBar({ chatId }: Props) {
    const roomId = String(chatId ?? 'default-room')
    const [pickerOpen, setPickerOpen] = useState(false)

    const room = useWhifCastStore((s) => s.rooms[roomId])
    const ensureRoom = useWhifCastStore((s) => s.ensureRoom)
    const toggleGuest = useWhifCastStore((s) => s.toggleGuestCharacter)
    const adjustStatus = useWhifCastStore((s) => s.adjustStatus)
    const undoStatus = useWhifCastStore((s) => s.undoStatus)

    useEffect(() => {
        ensureRoom(roomId)
    }, [roomId, ensureRoom])

    const active = room ?? {
        chatId: roomId,
        mainCharacterName: 'ตัวละครหลัก',
        guestCharacterIds: [],
        values: {
            affection: 0,
            trust: 0,
            shyness: 30,
            boldness: 30,
            desire: 0,
            comfort: 40,
            arousal: 0,
        },
        history: [],
        persona: undefined,
    }

    const ctxInfo = computeCastContext({
        guestCount: active.guestCharacterIds.length,
    })

    return (
        <View style={{ paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#14151f', gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <Text style={{ color: '#f3f4f6', fontSize: 11, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                    Whif Mode • {ctxInfo.note}
                </Text>
                <TouchableOpacity
                    onPress={() => setPickerOpen(true)}
                    style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: '#4f46e5' }}>
                    <Text style={{ color: '#fff', fontSize: 10, fontWeight: '700' }}>
                        + ดึงตัวละคร ({active.guestCharacterIds.length})
                    </Text>
                </TouchableOpacity>
                <TouchableOpacity
                    onPress={() => undoStatus(roomId)}
                    disabled={active.history.length === 0}
                    style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: '#374151',
                        opacity: active.history.length === 0 ? 0.4 : 1,
                    }}>
                    <Text style={{ color: '#fff', fontSize: 10 }}>ย้อนกลับ</Text>
                </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {WHIF_STATUS_KEYS.map((key) => {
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
                                paddingVertical: 2,
                                gap: 3,
                            }}>
                            <Text style={{ color: '#f9fafb', fontSize: 10 }}>
                                {WHIF_STATUS_TH[key]}:{levelWordTh(val)}({val})
                            </Text>
                            <TouchableOpacity onPress={() => adjustStatus(roomId, key, -5)} style={{ paddingHorizontal: 3 }}>
                                <Text style={{ color: '#fca5a5', fontSize: 12, fontWeight: '700' }}>-</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={() => adjustStatus(roomId, key, 5)} style={{ paddingHorizontal: 3 }}>
                                <Text style={{ color: '#86efac', fontSize: 12, fontWeight: '700' }}>+</Text>
                            </TouchableOpacity>
                        </View>
                    )
                })}
            </View>

            <Modal visible={pickerOpen} transparent animationType="fade" onRequestClose={() => setPickerOpen(false)}>
                <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'center', padding: 20 }}>
                    <View style={{ backgroundColor: '#1e1f2b', borderRadius: 12, padding: 16, gap: 10 }}>
                        <Text style={{ color: '#fff', fontSize: 15, fontWeight: '700' }}>ดึงตัวละครเข้ามามีส่วนร่วมในฉาก</Text>
                        <Text style={{ color: '#cbd5e1', fontSize: 12 }}>{ctxInfo.note}</Text>
                        {SAMPLE_GUESTS.map((g) => {
                            const selected = active.guestCharacterIds.includes(g.id)
                            return (
                                <TouchableOpacity
                                    key={g.id}
                                    onPress={() => toggleGuest(roomId, g.id, g.name)}
                                    style={{
                                        padding: 10,
                                        borderRadius: 8,
                                        backgroundColor: selected ? '#312e81' : '#2b2d3d',
                                        flexDirection: 'row',
                                        justifyContent: 'space-between',
                                    }}>
                                    <Text style={{ color: '#fff', fontSize: 12 }}>{g.name}</Text>
                                    <Text style={{ color: selected ? '#a5b4fc' : '#94a3b8', fontSize: 12 }}>
                                        {selected ? 'อยู่ในฉาก ✓' : 'แตะเพื่อดึงเข้า'}
                                    </Text>
                                </TouchableOpacity>
                            )
                        })}
                        <TouchableOpacity
                            onPress={() => setPickerOpen(false)}
                            style={{ marginTop: 6, padding: 10, borderRadius: 8, backgroundColor: '#4f46e5', alignItems: 'center' }}>
                            <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>เสร็จสิ้น</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal>
        </View>
    )
}
`
)

// 5) แทรก <WhifTraitRandomizer /> ในหน้าสร้างตัวละคร
safePatch('screens/CharacterEditorScreen.tsx', [
    (src) => {
        if (src.includes('WhifTraitRandomizer')) return src
        let out = "import WhifTraitRandomizer from '@components/views/WhifTraitRandomizer'\n" + src
        if (out.includes('</SafeAreaView>')) {
            return out.replace('</SafeAreaView>', '<WhifTraitRandomizer />\n        </SafeAreaView>')
        }
        if (out.includes('</ScrollView>')) {
            return out.replace('</ScrollView>', '<WhifTraitRandomizer />\n            </ScrollView>')
        }
        if (out.includes('</KeyboardAwareScrollView>')) {
            return out.replace('</KeyboardAwareScrollView>', '<WhifTraitRandomizer />\n            </KeyboardAwareScrollView>')
        }
        return out
    },
])

// 6) แสดง <WhifCastBar /> ในหน้าแชท
for (const file of ['screens/ChatScreen/index.tsx', 'screens/ChatScreen/ChatWindow/index.tsx']) {
    safePatch(file, [
        (src) => {
            if (src.includes('WhifCastBar')) return src
            if (!src.includes('</SafeAreaView>') && !src.includes('<ChatInput')) return src
            let out = "import WhifCastBar from '@components/views/WhifCastBar'\n" + src
            if (out.includes('<ChatInput')) {
                out = out.replace('<ChatInput', '<WhifCastBar chatId="active" />\n            <ChatInput')
            } else {
                out = out.replace('</SafeAreaView>', '<WhifCastBar chatId="active" />\n        </SafeAreaView>')
            }
            return out
        },
    ])
}
