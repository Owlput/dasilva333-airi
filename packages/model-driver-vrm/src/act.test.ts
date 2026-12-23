/**
 * The ACT token language, as this driver projects it.
 *
 * The grammar assertions are the ones the published prompt depends on: `prompt.ts` emits the quoted form, this
 * module reads it back, and one of the two drifting silently would mean the model's own acting prompt names
 * tokens its driver refuses. The refusal rules (bare values, unknown verbs, empty keys) match the live2d
 * driver on purpose — one ACT language, four formats (plan §4.7).
 */
import { describe, expect, it } from 'vitest'

import { normalizeIntensity, parseVRMActToken } from './act'

describe('vrm act tokens', () => {
  it('parses the two forms the prompt publishes', () => {
    expect(parseVRMActToken('<|ACT:emotion="happy"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
    })
    expect(parseVRMActToken('<|ACT:motion="Wave (right)"|>'))
      .toEqual({
        actions: [
          { kind: 'motion', key: 'Wave (right)' },
        ],
      })
  })

  it('carries both actions in the order the token names them', () => {
    const parsed = parseVRMActToken('<|ACT:motion="Idle#0",emotion="smile"|>')
    expect(parsed?.actions).toEqual([
      { kind: 'motion', key: 'Idle#0' },
      { kind: 'emotion', key: 'smile' },
    ])
  })

  it('converts duration from seconds and clamps intensity into 0..1', () => {
    const parsed = parseVRMActToken('<|ACT:emotion="happy",intensity=1.4,duration="2.5"|>')
    expect(parsed?.intensity).toBe(1)
    expect(parsed?.durationMs).toBe(2500)
    expect(parseVRMActToken('<|ACT:emotion="happy",intensity=-3|>')?.intensity).toBe(0)
  })

  it('drops a malformed number instead of guessing one', () => {
    const parsed = parseVRMActToken('<|ACT:emotion="happy",intensity="lots",duration="soon"|>')
    expect(parsed?.intensity).toBeUndefined()
    expect(parsed?.durationMs).toBeUndefined()
    expect(parsed?.actions).toHaveLength(1)
  })

  it('keeps one action per verb — a repeat is the same intent written twice', () => {
    const parsed = parseVRMActToken('<|ACT:emotion="happy",emotion="sad"|>')
    expect(parsed?.actions).toEqual([
      { kind: 'emotion', key: 'happy' },
    ])
  })

  it('refuses a bare key, an empty key, an unknown verb, and a token with no action', () => {
    // Keys are quoted, always: `Wave (right)` contains a space a bare value would cut in half.
    expect(parseVRMActToken('<|ACT:emotion=happy|>')).toBeUndefined()
    expect(parseVRMActToken('<|ACT:emotion=""|>')).toBeUndefined()
    expect(parseVRMActToken('<|ACT:face="angry"|>')).toBeUndefined()
    expect(parseVRMActToken('<|ACT:intensity=0.5|>')).toBeUndefined()
    expect(parseVRMActToken('')).toBeUndefined()
    expect(parseVRMActToken('<|ACT:|>')).toBeUndefined()
  })

  it('tolerates whitespace around the marker', () => {
    expect(parseVRMActToken('  <|ACT: emotion = "happy" |>  ')?.actions[0]?.key).toBe('happy')
  })

  it('normalizes intensity at the edges', () => {
    expect(normalizeIntensity(-1)).toBe(0)
    expect(normalizeIntensity(0.5)).toBe(0.5)
    expect(normalizeIntensity(2)).toBe(1)
  })
})
