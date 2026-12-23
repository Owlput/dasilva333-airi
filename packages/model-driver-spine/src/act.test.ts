/**
 * The ACT grammar, Spine verbs.
 *
 * The load-bearing cases are the ones the shared prompt language depends on: quoted values only (a bare word
 * is not a pair the grammar recognizes, so it drops), bare numbers allowed (`motion=1`), modifiers bound to
 * the action that follows them, unknown verbs consumed so a following modifier cannot leak into the next
 * action, and de-duplication of repeated pairs.
 */
import { describe, expect, it } from 'vitest'

import { parseSpineActToken } from './act'

describe('parseSpineActToken', () => {
  it('parses a quoted emotion', () => {
    expect(parseSpineActToken('<|ACT:emotion="happy"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
    })
  })

  it('parses a quoted motion and a bare-number motion key', () => {
    expect(parseSpineActToken('<|ACT:motion="wave.jump"|>')?.actions).toEqual([
      { kind: 'motion', key: 'wave.jump' },
    ])
    expect(parseSpineActToken('<|ACT:motion=3|>')?.actions).toEqual([
      { kind: 'motion', key: '3' },
    ])
  })

  it('parses the combined form with per-action modifiers', () => {
    const parsed = parseSpineActToken('<|ACT:emotion="sad" intensity="0.6" motion="shiver" duration="2"|>')
    expect(parsed?.actions).toEqual([
      { kind: 'emotion', key: 'sad', intensity: 0.6 },
      { kind: 'motion', key: 'shiver', durationMs: 2000 },
    ])
  })

  it('clamps intensity and refuses negative durations', () => {
    expect(parseSpineActToken('<|ACT:emotion="angry" intensity=3|>')?.actions?.[0]?.intensity).toBe(1)
    // A negative duration is not a hold; the modifier drops and the action stays.
    const token = parseSpineActToken('<|ACT:emotion="sad" duration="-5"|>')
    expect(token?.actions).toEqual([
      { kind: 'emotion', key: 'sad' },
    ])
  })

  it('drops unknown verbs without letting their modifiers leak', () => {
    const parsed = parseSpineActToken('<|ACT:costume="school" emotion="happy"|>')
    expect(parsed?.actions).toEqual([
      { kind: 'emotion', key: 'happy' },
    ])
    // A modifier consumed by a dropped verb is gone: `intensity` belongs to the dropped `expression` verb.
    const leaked = parseSpineActToken('<|ACT:expression="smile" intensity="0.9" emotion="neutral"|>')
    expect(leaked?.actions).toEqual([
      { kind: 'emotion', key: 'neutral' },
    ])
  })

  it('refuses an unquoted word value whole', () => {
    // `happy` is not a quoted string nor a number, so no pair matches at all.
    expect(parseSpineActToken('<|ACT:emotion=happy|>')).toBeUndefined()
  })

  it('de-duplicates a repeated pair', () => {
    const parsed = parseSpineActToken('<|ACT:emotion="happy" emotion="happy"|>')
    expect(parsed?.actions).toHaveLength(1)
  })

  it('answers undefined for non-tokens and empty tokens', () => {
    expect(parseSpineActToken('hello')).toBeUndefined()
    expect(parseSpineActToken('<|ACT:|>')).toBeUndefined()
    expect(parseSpineActToken('<|ACT:emotion=""|>')).toBeUndefined()
  })
})
