/**
 * The morph-slot vocabulary (mmd/slots.ts): candidate tables, override precedence, and the resolved list a
 * mount feeds its map.
 *
 * The candidates are the port of the legacy `getFirstMatchedMorph` list order — Japanese names first because
 * MMD models are overwhelmingly authored in Japanese and an English fallback on a JP model silently binds
 * nothing. The override table is the user's escape hatch, so it must win *when the name exists* and lose
 * silently when it does not (a stale override must not strand a slot the model could otherwise fill).
 */
import { describe, expect, it } from 'vitest'

import {
  EMOTION_MORPHS,
  EMOTION_NAMES,
  MORPH_CANDIDATES,
  MORPH_SLOTS,
  resolveMorphName,
  resolveSlots,
  VOWEL_SLOTS,
} from './slots'

describe('the slot table', () => {
  it('covers every slot the renderer projects', () => {
    expect(MORPH_SLOTS).toHaveLength(14)
    expect(MORPH_SLOTS).toContain('vowelA')
    expect(MORPH_SLOTS).toContain('blinkLeft')
    expect(MORPH_SLOTS).toContain('serious')
    expect(VOWEL_SLOTS).toEqual([
      'vowelA',
      'vowelI',
      'vowelU',
      'vowelE',
      'vowelO',
    ])
  })

  it('lists Japanese candidates first for every slot', () => {
    for (const slot of MORPH_SLOTS) {
      const candidates = MORPH_CANDIDATES[slot]
      expect(candidates.length, slot).toBeGreaterThan(0)
      // Non-ASCII first: the JP authoring is the norm, the Latin spelling the fallback.
      expect(candidates[0], slot).toMatch(/[^\x00-\x7F]/)
    }
  })
})

describe('resolveMorphName', () => {
  const available = new Set(['あ', '笑い', 'wink', '真面目顔'])

  it('honours an override when the model actually has that morph', () => {
    expect(resolveMorphName('smile', available, { smile: '笑い' })).toBe('笑い')
    expect(resolveMorphName('vowelA', available, { vowelA: 'wink' })).toBe('wink')
  })

  it('ignores an override naming a morph the model lacks (and falls back to the table)', () => {
    expect(resolveMorphName('vowelA', available, { vowelA: '不存在' })).toBe('あ')
  })

  it('falls back through the candidate order', () => {
    expect(resolveMorphName('blinkLeft', available)).toBe('wink')
  })

  it('yields nothing for a slot no candidate fills', () => {
    expect(resolveMorphName('anger', available)).toBeUndefined()
  })
})

describe('resolveSlots', () => {
  it('returns one entry per filled slot, skipping empty ones', () => {
    const resolved = resolveSlots(new Set(['あ', '笑い']))
    expect(resolved).toContainEqual({ slot: 'vowelA', name: 'あ' })
    expect(resolved).toContainEqual({ slot: 'smile', name: '笑い' })
    expect(resolved.find(entry => entry.slot === 'anger')).toBeUndefined()
  })

  it('applies overrides across the whole pass', () => {
    const resolved = resolveSlots(new Set(['あ', 'i']), { vowelA: 'i', vowelI: 'あ' })
    expect(resolved).toContainEqual({ slot: 'vowelA', name: 'i' })
    expect(resolved).toContainEqual({ slot: 'vowelI', name: 'あ' })
  })

  it('produces nothing for a model with no known morphs', () => {
    expect(resolveSlots(new Set(['カスタムモーフ']))).toEqual([])
  })
})

describe('the emotion projection', () => {
  it('carries the nine legacy emotion names', () => {
    expect([...EMOTION_NAMES].sort()).toEqual(
      [
        'angry',
        'awkward',
        'curious',
        'happy',
        'neutral',
        'question',
        'sad',
        'surprised',
        'think',
      ].sort(),
    )
  })

  it('spells every emotion influence with a real slot and a bounded weight', () => {
    for (const name of EMOTION_NAMES) {
      const emotion = EMOTION_MORPHS[name]
      expect(emotion.blendDuration, name).toBeGreaterThan(0)
      for (const influence of emotion.influences) {
        expect(MORPH_SLOTS, `${name}:${influence.slot}`).toContain(influence.slot)
        expect(influence.value, `${name}:${influence.slot}`).toBeGreaterThan(0)
        expect(influence.value, `${name}:${influence.slot}`).toBeLessThanOrEqual(1)
      }
    }
  })

  it('keeps neutral as the all-zero emotion (the rest, not a face)', () => {
    expect(EMOTION_MORPHS.neutral.influences).toEqual([])
  })
})
