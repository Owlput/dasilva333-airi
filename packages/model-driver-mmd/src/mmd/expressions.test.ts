/**
 * Expression math (mmd/expressions.ts): what a cue key resolves to, how it scales, and what rest restores.
 *
 * The load-bearing behaviors are the ones faces get wrong when they drift: an emotion must zero the *other*
 * expression slots (stacked smiles over sad faces is the #590 lesson), intensity must scale table values
 * without letting them escape 0..1, and rest must be a full reset — a leftover blink or vowel from a
 * half-spoken sentence is exactly what users report as "her face is stuck".
 */
import type { MorphSlot } from './slots'

import { describe, expect, it } from 'vitest'

import { blendInfluence, clamp01, easeInOutCubic, expressionTargets, restTargets } from './expressions'

const nameBySlot = new Map<MorphSlot, string>([
  ['smile', '笑い'],
  ['sad', '悲しい顔'],
  ['anger', '怒り'],
  ['troubled', '困る'],
  ['vowelA', 'あ'],
  ['vowelO', 'お'],
  ['blink', 'まばたする'],
])
const rawMorphs = new Set([
  '笑い',
  '悲しい顔',
  '怒り',
  '困る',
  'あ',
  'お',
  'まばたする',
  'カスタム',
])

function targets(key: string, intensity?: number) {
  return expressionTargets(key, {
    nameBySlot,
    rawMorphs,
    ...(intensity !== undefined
      ? { intensity }
      : {}),
  })
}

describe('blend math', () => {
  it('clamps to the unit interval', () => {
    expect(clamp01(-2)).toBe(0)
    expect(clamp01(2)).toBe(1)
    expect(clamp01(0.5)).toBe(0.5)
  })

  it('eases symmetrically: fixed at the ends, halfway in the middle', () => {
    expect(easeInOutCubic(0)).toBe(0)
    expect(easeInOutCubic(1)).toBe(1)
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5)
    // Slow at the ends, fast in the middle.
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25)
    expect(easeInOutCubic(0.75)).toBeGreaterThan(0.75)
  })

  it('blends start to target monotonically and clamps progress', () => {
    expect(blendInfluence(0, 1, 0)).toBe(0)
    expect(blendInfluence(0, 1, 1)).toBe(1)
    expect(blendInfluence(0, 1, 5)).toBe(1)
    expect(blendInfluence(1, 0, 0.5)).toBeCloseTo(0.5)
  })
})

describe('expressionTargets: emotion keys', () => {
  it('projects the table and zeroes the competing face slots', () => {
    const happy = targets('happy')
    expect(happy).toBeDefined()
    expect(happy?.emotion).toBe('happy')
    expect(happy?.weights.get('笑い')).toBe(0.8)
    expect(happy?.weights.get('あ')).toBe(0.2)
    // sad/anger/troubled are expression slots the emotion does not name: explicitly zeroed.
    expect(happy?.weights.get('悲しい顔')).toBe(0)
    expect(happy?.weights.get('怒り')).toBe(0)
    expect(happy?.weights.get('困る')).toBe(0)
  })

  it('leaves slots outside the expression group alone (blink belongs to the blink loop)', () => {
    const happy = targets('happy')
    expect(happy?.weights.has('まばたする')).toBe(false)
  })

  it('scales table values by intensity and clamps', () => {
    expect(targets('happy', 0.5)?.weights.get('笑い')).toBeCloseTo(0.4)
    expect(targets('happy', 3)?.weights.get('笑い')).toBe(0.8)
    expect(targets('happy', -1)?.weights.get('笑い')).toBe(0)
  })

  it('refuses an emotion whose slots this rig lacks entirely', () => {
    expect(expressionTargets('angry', {
      nameBySlot: new Map(),
      rawMorphs,
    })).toBeUndefined()
  })

  it('uses the table blend duration', () => {
    expect(targets('surprised')?.duration).toBe(0.15)
    expect(targets('happy')?.duration).toBe(0.4)
  })
})

describe('expressionTargets: slot and raw keys', () => {
  it('resolves a slot name to its morph at full intensity in 0.3 s', () => {
    const smile = targets('smile')
    expect(smile?.emotion).toBeUndefined()
    expect(smile?.duration).toBe(0.3)
    expect([
      ...smile?.weights.entries() ?? [],
    ]).toEqual([
      ['笑い', 1],
    ])
  })

  it('resolves a raw morph name the rig carries', () => {
    const raw = targets('カスタム')
    expect([
      ...raw?.weights.entries() ?? [],
    ]).toEqual([
      ['カスタム', 1],
    ])
  })

  it('scales slot and raw hits by intensity too', () => {
    expect(targets('smile', 0.4)?.weights.get('笑い')).toBeCloseTo(0.4)
  })

  it('yields nothing for a name in neither vocabulary', () => {
    expect(targets('no-such-face')).toBeUndefined()
  })
})

describe('restTargets', () => {
  it('zeros every resolved slot with no resting expression', () => {
    const rest = restTargets(undefined, { nameBySlot, rawMorphs })
    expect([
      ...rest.values(),
    ]).toEqual([0, 0, 0, 0, 0, 0, 0])
    expect(rest.get('まばたする')).toBe(0)
  })

  it('re-applies the resting expression at full table weights', () => {
    const rest = restTargets('happy', { nameBySlot, rawMorphs })
    expect(rest.get('笑い')).toBe(0.8)
    expect(rest.get('あ')).toBe(0.2)
    expect(rest.get('悲しい顔')).toBe(0)
    expect(rest.get('まばたする')).toBe(0)
  })

  it('accepts a raw morph as the resting expression', () => {
    const rest = restTargets('カスタム', { nameBySlot, rawMorphs })
    expect(rest.get('カスタム')).toBe(1)
    // Still a full reset otherwise:
    expect(rest.get('笑い')).toBe(0)
  })

  it('degrades to all-zeros when the resting name no longer resolves', () => {
    const rest = restTargets('deleted-morph', { nameBySlot, rawMorphs })
    expect([
      ...rest.values(),
    ].every(value => value === 0)).toBe(true)
  })
})
