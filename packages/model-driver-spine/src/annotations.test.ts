/**
 * The token vocabulary rules (`annotations.ts`), Spine flavour.
 *
 * What is specific enough here to be worth pinning: the side-map storage shape (names must survive a runtime
 * catalogue rewrite), the reserved status of the nine emotion keys, and the rule that a motion name also walks
 * the emotion namespace — because a motion token naming an emotion has always played the emotion animation.
 * All DOM-free.
 */
import type { StoredSpine } from './storage'

import { describe, expect, it } from 'vitest'

import {
  animationDisplayLabel,
  findAnnotationConflict,
  modelNote,
  normalizeAnnotationText,
  normalizeTokenName,
  publishedAnimationName,
  publishedEmotionName,
  resolveEmotionKey,
  resolveMotionName,
} from './annotations'

function record(overrides: Partial<StoredSpine> = {}): StoredSpine {
  return {
    modelId: 'model_1',
    name: 'Sakura',
    importedAt: 1000,
    byteSize: 10,
    variants: [],
    profiles: [
      { profileId: 'profile_1', name: 'Default' },
    ],
    animations: [
      { name: 'wave' },
      { name: 'think.loop', durationMs: 900 },
    ],
    skins: [],
    resolvedEmotions: ['happy', 'think'],
    emotionNotes: {
      happy: { callName: 'cheer', label: 'Beaming' },
    },
    animationNotes: {
      wave: { callName: 'greeting', label: 'A slow wave' },
    },
    ...overrides,
  } as StoredSpine
}

describe('normalization', () => {
  it('strips every character that would end or escape a marker', () => {
    expect(normalizeTokenName('say "hi" |> now')).toBe('say hi now')
    expect(normalizeTokenName('a\\b<c>d|e')).toBe('a b c d e')
  })

  it('collapses runs, trims, and caps at the marker budgets', () => {
    expect(normalizeTokenName('  lots \n of \t space  ')).toBe('lots of space')
    expect(normalizeTokenName('x'.repeat(120))).toHaveLength(40)
    expect(normalizeAnnotationText('A  two-\nline note.')).toBe('A two- line note.')
    expect(normalizeAnnotationText('x'.repeat(400))).toHaveLength(240)
  })
})

describe('published names and labels', () => {
  it('prefers the side-map alias, falls back to the raw name', () => {
    const r = record()
    expect(publishedEmotionName(r, 'happy')).toBe('cheer')
    expect(publishedEmotionName(r, 'sad')).toBe('sad')
    expect(publishedAnimationName(r, 'wave')).toBe('greeting')
    expect(publishedAnimationName(r, 'think.loop')).toBe('think.loop')
    expect(animationDisplayLabel(r, 'wave')).toBe('A slow wave')
    expect(animationDisplayLabel(r, 'think.loop')).toBe('think.loop')
  })

  it('prefers the prompt-facing note and falls back to the human note', () => {
    expect(modelNote(undefined)).toBeUndefined()
    expect(modelNote({ description: 'for you' })).toBe('for you')
    expect(modelNote({ description: 'for you', promptNote: 'for the model' })).toBe('for the model')
  })
})

describe('cue resolution', () => {
  it('answers an emotion key first, then an alias, and passes unknown names through', () => {
    const r = record()
    expect(resolveEmotionKey(r, 'happy')).toBe('happy')
    expect(resolveEmotionKey(r, 'cheer')).toBe('happy')
    expect(resolveEmotionKey(r, 'greeting')).toBe('greeting')
  })

  it('walks both namespaces for a motion name, landing on the skeleton\'s own spelling', () => {
    const r = record()
    expect(resolveMotionName(r, 'think.loop')).toBe('think.loop')
    expect(resolveMotionName(r, 'greeting')).toBe('wave')
    // Emotion keys play as motions today; their aliases resolve to the key they annotate.
    expect(resolveMotionName(r, 'think')).toBe('think')
    expect(resolveMotionName(r, 'cheer')).toBe('happy')
    expect(resolveMotionName(r, 'backflip')).toBe('backflip')
  })
})

describe('alias conflicts', () => {
  it('keeps the nine emotion keys reserved in both namespaces', () => {
    const r = record()
    // Claiming another emotion's key would be shadowed by the key itself — resolution is key-first, forever.
    expect(findAnnotationConflict('emotion', 'happy', 'think', r)).toBe('think')
    expect(findAnnotationConflict('animation', 'wave', 'think', r)).toBe('think')
  })

  it('refuses a name another animation or alias already answers to', () => {
    const r = record()
    expect(findAnnotationConflict('animation', 'wave', 'think.loop', r)).toBe('think.loop')
    expect(findAnnotationConflict('animation', 'wave', 'greeting', r)).toBeUndefined() // its own alias
    expect(findAnnotationConflict('animation', 'wave', 'cheer', r)).toBeUndefined() // emotions are a separate token kind here
    expect(findAnnotationConflict('animation', 'wave', 'free', r)).toBeUndefined()
    expect(findAnnotationConflict('emotion', 'happy', 'cheer', r)).toBeUndefined() // its own alias
    expect(findAnnotationConflict('emotion', 'happy', 'beaming', r)).toBeUndefined()
  })
})
