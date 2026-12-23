/**
 * The animation vocabulary — ports of `constants/emotions.ts` and `composables/spine/animation-manager.ts`.
 *
 * Spine has no morphs: an emotion *is* an animation, played over the idle loop on the emotion track and
 * reverted when it completes. Two legacy halves are load-bearing and ship unchanged: the 4-stage fuzzy name
 * resolution (a skeleton authored `Jumping` answers `jump`), and the idle pick (requested → `*idle*` →
 * `*stand*` → first). The emotion→name table follows the Esoteric sample conventions (`celebrate` for happy,
 * `idle` for neutral) — models with custom names override per-slot through the profile, not the table.
 */

import type { EmotionKey } from '../act'

/** Track 0: the persistent idle loop; track 1: one-shot emotions layered over it (`emotions.ts:15-26`). */
export const SPINE_IDLE_TRACK = 0
export const SPINE_EMOTION_TRACK = 1

/**
 * AIRI emotion → canonical Spine animation name (`emotions.ts:35-66`, verbatim values).
 * Happy is `celebrate`, Neutral is the idle animation itself; the rest match by name.
 */
export const EMOTION_ANIMATIONS: Record<EmotionKey, string> = {
  happy: 'celebrate',
  sad: 'sad',
  angry: 'angry',
  think: 'think',
  surprised: 'surprise',
  awkward: 'awkward',
  question: 'question',
  curious: 'curious',
  neutral: 'idle',
}

export const EMOTION_KEYS = Object.keys(EMOTION_ANIMATIONS) as EmotionKey[]

/**
 * The closest matching animation name for a request (`animation-manager.ts:43-69`): exact, then
 * case-insensitive exact, then a skeleton animation containing the request, then the request containing a
 * skeleton animation. Order matters — it is the whole fuzzy contract the panels and cues rely on.
 */
export function resolveAnimation(animations: string[], preferred: string): string | undefined {
  if (animations.length === 0)
    return undefined

  const exact = animations.find(name => name === preferred)
  if (exact)
    return exact

  const ci = animations.find(name => name.toLowerCase() === preferred.toLowerCase())
  if (ci)
    return ci

  const contains = animations.find(name => name.toLowerCase().includes(preferred.toLowerCase()))
  if (contains)
    return contains

  const reverse = animations.find(name => preferred.toLowerCase().includes(name.toLowerCase()))
  if (reverse)
    return reverse

  return undefined
}

/**
 * Which animation actually loops on the idle track (`animation-manager.ts:71-95`): an explicit hit that is
 * idle-shaped wins; a generic `idle` request — or a resolution that clearly is not one — upgrades to the
 * best `*idle*`/`*stand*`/first candidate. Returning `undefined` means "empty the track" (the legacy
 * `setEmptyAnimation`), which the caller distinguishes from a miss.
 */
export function pickIdleAnimation(animations: string[], requested: string): string | undefined {
  if (requested === '')
    return undefined

  let resolved = resolveAnimation(animations, requested)
  const isGenericIdleRequest = requested.toLowerCase() === 'idle'
  const isResolvedNonIdle = resolved !== undefined
    && !resolved.toLowerCase().includes('idle')
    && !resolved.toLowerCase().includes('stand')

  if (!resolved || isGenericIdleRequest || isResolvedNonIdle) {
    const bestIdle = animations.find(a => a.toLowerCase().includes('idle'))
      ?? animations.find(a => a.toLowerCase().includes('stand'))
      ?? animations[0]
    if (bestIdle)
      resolved = bestIdle
  }

  return resolved
}

/**
 * The idle-cycle list from the legacy `idleAnimations` prop (`Model.vue:466,811-843`): entries are
 * `spine:<animation name>`; other formats (a Live2D list sharing the setting) are ignored.
 */
export function parseSpineIdleCycleNames(entries: string[]): string[] {
  return entries
    .filter(name => name.startsWith('spine:'))
    .map(name => name.slice('spine:'.length))
    .filter(name => name.length > 0)
}

/**
 * The next animation in a cycling idle set (`Model.vue:824-841`): random among the others for a multi-entry
 * cycle, the single entry repeated for a one-entry cycle, `undefined` for an empty one (caller falls back to
 * the base idle). `rng` is injected so the rule is testable without determinism hacks.
 */
export function pickIdleCycleNext(names: string[], current: string | undefined, rng: () => number = Math.random): string | undefined {
  if (names.length <= 0)
    return undefined
  if (names.length === 1)
    return names[0]

  const pool = names.filter(name => name !== current)
  const options = pool.length > 0
    ? pool
    : names
  return options[Math.floor(rng() * options.length)] ?? options[0]
}
