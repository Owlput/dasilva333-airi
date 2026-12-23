/**
 * Pure expression math: emotion → morph-weight targets, blending, resting state.
 *
 * Everything the view writes into `morphTargetInfluences` is decided here over plain Maps, so the emotion
 * table's behavior (which slots zero, how intensity scales, what "rest" restores) is testable in plain Node —
 * this is the module the VRM driver's `cues.test.ts` analog drives.
 */
import type { EmotionMorphState, MorphSlot } from './slots'

import { EMOTION_MORPHS, EMOTION_NAMES, EXPRESSION_SLOTS } from './slots'

export function clamp01(value: number): number {
  return value < 0
    ? 0
    : value > 1
      ? 1
      : value
}

export function easeInOutCubic(t: number): number {
  return t < 0.5
    ? 4 * t * t * t
    : 1 - (-2 * t + 2) ** 3 / 2
}

/** One frame of a cross-fade between the weights captured at start and the cue's targets. */
export function blendInfluence(start: number, target: number, progress: number): number {
  return clamp01(start + (target - start) * easeInOutCubic(clamp01(progress)))
}

export interface ExpressionTargets {
  /** Raw morph name → full-weight target. Slots the emotion does not name are explicitly zeroed. */
  weights: Map<string, number>
  /** Cross-fade seconds. */
  duration: number
  /** The emotion name when the key resolved through the table, else undefined. */
  emotion?: string
}

/**
 * Resolve an expression key to concrete morph weights.
 *
 * Three vocabularies, in precedence: an AIRI emotion name (projects `EMOTION_MORPHS` over the resolved slots,
 * zeroing the other expression slots so faces do not stack — the #590 lesson), a resolved **slot** name, or a
 * raw morph name the rig happens to carry. An unresolvable key yields `undefined` and the cue layer answers
 * `unknown-key`.
 */
export function expressionTargets(
  key: string,
  options: {
    nameBySlot: ReadonlyMap<MorphSlot, string>
    rawMorphs: ReadonlySet<string>
    intensity?: number
  },
): ExpressionTargets | undefined {
  const intensity = clamp01(options.intensity ?? 1)

  if (EMOTION_NAMES.includes(key)) {
    const emotion: EmotionMorphState = EMOTION_MORPHS[key]
    const weights = new Map<string, number>()
    for (const slot of EXPRESSION_SLOTS) {
      const name = options.nameBySlot.get(slot)
      if (name !== undefined)
        weights.set(name, 0)
    }
    for (const influence of emotion.influences) {
      const name = options.nameBySlot.get(influence.slot)
      if (name !== undefined)
        weights.set(name, clamp01(influence.value * intensity))
    }
    // An emotion whose slots this rig lacks entirely draws nothing; refusing beats silently no-op'ing.
    if (weights.size === 0)
      return undefined
    return { weights, duration: emotion.blendDuration, emotion: key }
  }

  const bySlot = options.nameBySlot.get(key as MorphSlot)
  const name = bySlot ?? (options.rawMorphs.has(key)
    ? key
    : undefined)
  if (name === undefined)
    return undefined
  return {
    weights: new Map([
      [name, intensity],
    ]),
    duration: 0.3,
  }
}

/**
 * The weights to return to: all zeros, plus the profile's resting expression (emotion table or single morph).
 */
export function restTargets(
  resting: string | undefined,
  options: {
    nameBySlot: ReadonlyMap<MorphSlot, string>
    rawMorphs: ReadonlySet<string>
  },
): Map<string, number> {
  const weights = new Map<string, number>()
  for (const name of options.nameBySlot.values())
    weights.set(name, 0)
  if (!resting)
    return weights
  const resolved = expressionTargets(resting, { nameBySlot: options.nameBySlot, rawMorphs: options.rawMorphs })
  if (!resolved)
    return weights
  // Rest weights are full table values (an expression, not a momentary cue).
  for (const [name, value] of resolved.weights)
    weights.set(name, value)
  return weights
}
