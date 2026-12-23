/**
 * The MMD expression vocabulary: logical morph slots, their candidate spellings, and the emotion table.
 *
 * This module is the reason the MMD driver's expression keys are stable across models. PMX rigs name their
 * morphs whatever the author chose (almost always Japanese: 笑い, ウインク, あ), so a prompt that named raw
 * morphs would break on every wardrobe swap. AIRI drives **slots** — vowels, blinks, six emotion slots — and the
 * resolver picks the first candidate the loaded mesh actually has, with a per-profile override for rigs that
 * spell things oddly. Ported from `packages/stage-ui-mmd/src/constants/morphs.ts` with two driver-side changes:
 * slot names are plain strings (no enum import at the contract boundary), and the resolution function is total
 * over a name set so it is testable in plain Node (morph.test.ts's fake dictionary works unchanged).
 *
 * Pure data + pure functions: no Three, no DOM — the mount imports it, the prompt module imports the emotion
 * aliases, and the cues layer refuses `unknown-key` against exactly this table.
 */

export type MorphSlot
  = | 'vowelA'
    | 'vowelI'
    | 'vowelU'
    | 'vowelE'
    | 'vowelO'
    | 'blink'
    | 'blinkLeft'
    | 'blinkRight'
    | 'smile'
    | 'anger'
    | 'sad'
    | 'surprise'
    | 'troubled'
    | 'serious'

export const MORPH_SLOTS: readonly MorphSlot[] = [
  'vowelA',
  'vowelI',
  'vowelU',
  'vowelE',
  'vowelO',
  'blink',
  'blinkLeft',
  'blinkRight',
  'smile',
  'anger',
  'sad',
  'surprise',
  'troubled',
  'serious',
]

/** Vowel slots in the order a lip stage would use them (kept for the panel; the view does not lip-sync yet). */
export const VOWEL_SLOTS: readonly MorphSlot[] = [
  'vowelA',
  'vowelI',
  'vowelU',
  'vowelE',
  'vowelO',
]

/**
 * Ordered candidate morph names per logical slot — legacy table verbatim.
 *
 * Order matters: the first existing candidate wins. Japanese names come first because the overwhelming majority
 * of MMD models ship them; English fallbacks cover the minority of Western/Blender-exported models.
 */
export const MORPH_CANDIDATES: Record<MorphSlot, readonly string[]> = {
  vowelA: ['あ', 'a', 'A'],
  vowelI: ['い', 'i', 'I'],
  vowelU: ['う', 'u', 'U'],
  vowelE: ['え', 'e', 'E'],
  vowelO: ['お', 'o', 'O'],
  blink: ['まばたき', 'blink', 'Blink'],
  blinkLeft: ['ウィンク', 'ウインク', 'wink', 'Wink'],
  blinkRight: [
    'ウィンク右',
    'ウインク右',
    'ウィンク2',
    'wink_r',
    'Wink_R',
  ],
  smile: ['笑い', 'にこり', 'わらい', 'smile', 'Smile'],
  anger: ['怒り', 'いかり', 'anger', 'Anger'],
  sad: ['悲しい', '悲しむ', 'sad', 'Sad'],
  surprise: ['驚き', 'びっくり', 'surprise', 'Surprise'],
  troubled: ['困る', 'こまる', 'troubled', 'Troubled'],
  serious: ['真面目', 'じと目', 'serious', 'Serious'],
}

/**
 * Resolve a slot to the morph name one model actually uses: override first, then candidates in order.
 * `available` is the mesh's `morphTargetDictionary` key set.
 */
export function resolveMorphName(
  slot: MorphSlot,
  available: ReadonlySet<string>,
  overrides: Partial<Record<string, string>> = {},
): string | undefined {
  const override = overrides[slot]
  if (override && available.has(override))
    return override
  for (const candidate of MORPH_CANDIDATES[slot]) {
    if (available.has(candidate))
      return candidate
  }
  return undefined
}

/** Every slot the model can draw, in table order. */
export function resolveSlots(available: ReadonlySet<string>, overrides: Partial<Record<string, string>> = {}): Array<{ slot: MorphSlot, name: string }> {
  const resolved: Array<{ slot: MorphSlot, name: string }> = []
  for (const slot of MORPH_SLOTS) {
    const name = resolveMorphName(slot, available, overrides)
    if (name !== undefined)
      resolved.push({ slot, name })
  }
  return resolved
}

/** One weighted morph target an emotion asks for. */
export interface MorphInfluence {
  slot: MorphSlot
  /** Full-weight target in [0, 1]; the applied weight scales by intensity. */
  value: number
}

export interface EmotionMorphState {
  influences: MorphInfluence[]
  /** Cross-fade duration in seconds. */
  blendDuration: number
}

/**
 * The AIRI emotions this driver projects onto morph slots — legacy table verbatim, including its tuning:
 * primary weights stay 0.7–0.8, not 1.0, because full weight read as over-expressive (the #590 lesson carried
 * from VRM), and a few emotions add a small mouth accent so the face does not read flat.
 */
export const EMOTION_MORPHS: Record<string, EmotionMorphState> = {
  happy: {
    influences: [
      { slot: 'smile', value: 0.8 },
      { slot: 'vowelA', value: 0.2 },
    ],
    blendDuration: 0.4,
  },
  sad: {
    influences: [
      { slot: 'sad', value: 0.75 },
      { slot: 'troubled', value: 0.3 },
    ],
    blendDuration: 0.4,
  },
  angry: {
    influences: [
      { slot: 'anger', value: 0.8 },
    ],
    blendDuration: 0.3,
  },
  surprised: {
    influences: [
      { slot: 'surprise', value: 0.8 },
      { slot: 'vowelO', value: 0.4 },
    ],
    blendDuration: 0.15,
  },
  think: {
    influences: [
      { slot: 'troubled', value: 0.5 },
      { slot: 'serious', value: 0.4 },
    ],
    blendDuration: 0.5,
  },
  awkward: {
    influences: [
      { slot: 'troubled', value: 0.6 },
      { slot: 'smile', value: 0.2 },
    ],
    blendDuration: 0.4,
  },
  question: {
    influences: [
      { slot: 'troubled', value: 0.4 },
      { slot: 'surprise', value: 0.2 },
    ],
    blendDuration: 0.4,
  },
  curious: {
    influences: [
      { slot: 'surprise', value: 0.35 },
      { slot: 'smile', value: 0.25 },
    ],
    blendDuration: 0.4,
  },
  neutral: { influences: [], blendDuration: 0.6 },
}

/** The emotion names an authored prompt may cue; every one resolves through the table above. */
export const EMOTION_NAMES: readonly string[] = Object.keys(EMOTION_MORPHS)

/** The expression slots an emotion transition may touch; others are zeroed by the same transition. */
export const EXPRESSION_SLOTS: readonly MorphSlot[] = [
  'smile',
  'anger',
  'sad',
  'surprise',
  'troubled',
  'serious',
]
