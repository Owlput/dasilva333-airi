/**
 * The ACT token grammar as the MMD driver reads it (§9.8).
 *
 * One language across drivers is the point: the accepted forms, the quote requirement on action keys, and the
 * whole-token refusal on unknown verbs must behave exactly as the live2d/VRM drivers' suites assert, or the
 * same acting prompt parses differently per format. What is MMD-specific is the verb set: `emotion` and
 * `motion`, nothing else.
 */
import { describe, expect, it } from 'vitest'

import { normalizeIntensity, parseMMDActToken } from './act'

describe('parseMMDActToken', () => {
  it('parses the marked form both prompt.ts emits', () => {
    expect(parseMMDActToken('<|ACT:emotion="happy"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
    })
    expect(parseMMDActToken('<|ACT:motion="wave.vmd"|>')).toEqual({
      actions: [
        { kind: 'motion', key: 'wave.vmd' },
      ],
    })
  })

  it('takes a JP slot or morph name verbatim', () => {
    expect(parseMMDActToken('<|ACT:emotion="笑い"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: '笑い' },
      ],
    })
  })

  it('carries intensity and duration when present', () => {
    const parsed = parseMMDActToken('<|ACT:emotion="sad" intensity=0.6 duration="2.5"|>')
    expect(parsed?.intensity).toBeCloseTo(0.6)
    expect(parsed?.durationMs).toBeCloseTo(2500)
  })

  it('orders actions as the token names them and merges duplicate verbs', () => {
    const parsed = parseMMDActToken('<|ACT:motion="a" emotion="happy" motion="b"|>')
    expect(parsed?.actions).toEqual([
      { kind: 'motion', key: 'a' },
      { kind: 'emotion', key: 'happy' },
    ])
  })

  it('requires quotes on action keys (a bare name is ambiguous against parameters)', () => {
    expect(parseMMDActToken('<|ACT:emotion=happy|>')).toBeUndefined()
  })

  it('refuses unknown verbs whole', () => {
    expect(parseMMDActToken('<|ACT:emotion="happy" costume="school"|>')).toBeUndefined()
    expect(parseMMDActToken('<|ACT:expression="smile"|>')).toBeUndefined()
  })

  it('refuses a token naming no action', () => {
    expect(parseMMDActToken('<|ACT:intensity=0.5|>')).toBeUndefined()
    expect(parseMMDActToken('<|ACT:|>')).toBeUndefined()
  })

  it('refuses junk and non-strings', () => {
    expect(parseMMDActToken('happy')).toBeUndefined()
    expect(parseMMDActToken('')).toBeUndefined()
    expect(parseMMDActToken(undefined as unknown as string)).toBeUndefined()
  })

  it('ignores non-negative nonsense parameters but keeps the actions', () => {
    // A garbage intensity is "absent", not "0": the cue then uses its own default.
    const parsed = parseMMDActToken('<|ACT:emotion="happy" intensity="abc"|>')
    expect(parsed?.actions).toHaveLength(1)
    expect(parsed?.intensity).toBeUndefined()
    expect(parseMMDActToken('<|ACT:motion="a" duration="-1"|>')?.durationMs).toBeUndefined()
  })
})

describe('normalizeIntensity', () => {
  it('clamps to the unit interval', () => {
    expect(normalizeIntensity(-3)).toBe(0)
    expect(normalizeIntensity(0.5)).toBe(0.5)
    expect(normalizeIntensity(3)).toBe(1)
  })
})
