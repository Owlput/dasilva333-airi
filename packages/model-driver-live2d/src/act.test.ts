/**
 * ACT-token projection (D-10, RFC 0002 §9.8).
 *
 * The tokens this driver publishes are the ones it must be able to perform: `<|ACT:emotion="…"|>` for an expression and
 * `<|ACT:motion="…"|>` for a motion. AIRI's acting prompt documents two more shapes on top of them — an `intensity`, a
 * `duration`, and a token that names a face *and* a motion — and those are parsed here so the pair survives the trip
 * instead of being dropped at the driver's door. These cases pin the accepted forms and, just as importantly, that
 * nothing else is guessed at.
 */
import { describe, expect, it } from 'vitest'

import { parseLive2DActToken } from './act'

describe('parsing an ACT token', () => {
  it('projects the two forms the prompt publishes', () => {
    expect(parseLive2DActToken('<|ACT:emotion="happy"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
    })
    expect(parseLive2DActToken('<|ACT:motion="Idle#0"|>')).toEqual({
      actions: [
        { kind: 'motion', key: 'Idle#0' },
      ],
    })
  })

  it('keeps a key that contains characters the format uses', () => {
    // Motion keys are `group#index`, and a settings name may contain spaces or punctuation.
    expect(parseLive2DActToken('<|ACT:motion="Tap Body#2"|>')).toEqual({
      actions: [
        { kind: 'motion', key: 'Tap Body#2' },
      ],
    })
    expect(parseLive2DActToken('<|ACT:emotion="F01 (blush)"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'F01 (blush)' },
      ],
    })
  })

  it('accepts the bare pair form, but only for the two verbs it knows', () => {
    expect(parseLive2DActToken('emotion="happy"')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
    })
    expect(parseLive2DActToken('motion="Idle#0"')).toEqual({
      actions: [
        { kind: 'motion', key: 'Idle#0' },
      ],
    })
    expect(parseLive2DActToken('expression="happy"')).toBeUndefined()
    expect(parseLive2DActToken('sticker="wave"')).toBeUndefined()
  })

  it('tolerates surrounding whitespace around a well-formed token', () => {
    expect(parseLive2DActToken('  <|ACT:emotion="happy"|>\n')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
    })
  })

  it('carries the intensity and the hold the acting prompt documents', () => {
    expect(parseLive2DActToken('<|ACT:emotion="happy",intensity="0.8",duration="3"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
      intensity: 0.8,
      // Seconds in the token language, milliseconds in the shape the renderer holds.
      durationMs: 3000,
    })
  })

  it('projects a token that names a face and a motion at once', () => {
    expect(parseLive2DActToken('<|ACT:emotion="happy",motion="wave",duration="3"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
        { kind: 'motion', key: 'wave' },
      ],
      durationMs: 3000,
    })
  })

  it('reads the parameters in any order and without quotes', () => {
    expect(parseLive2DActToken('<|ACT:intensity=0.5,emotion="happy"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
      intensity: 0.5,
    })
    // A hold of zero is an expression request too: it is how the documented form says "back to neutral".
    expect(parseLive2DActToken('<|ACT:emotion="happy",duration="0"|>')).toEqual({
      actions: [
        { kind: 'emotion', key: 'happy' },
      ],
      durationMs: 0,
    })
  })

  it('clamps an out-of-range intensity instead of refusing the token', () => {
    expect(parseLive2DActToken('<|ACT:emotion="happy",intensity="1.7"|>')?.intensity).toBe(1)
    expect(parseLive2DActToken('<|ACT:emotion="happy",intensity="-0.5"|>')?.intensity).toBe(0)
    // A hold that cannot be parsed is no hold at all: the driver's own default applies.
    expect(parseLive2DActToken('<|ACT:emotion="happy",duration="soon"|>')?.durationMs).toBeUndefined()
  })

  it('refuses a verb it does not know, even beside one it does', () => {
    // Half a token is not a token this driver may perform: the caller and the renderer disagree about the language.
    expect(parseLive2DActToken('<|ACT:emotion="happy",vfx="sparkle"|>')).toBeUndefined()
  })

  it('refuses to guess when the token is malformed or names nothing', () => {
    expect(parseLive2DActToken('')).toBeUndefined()
    expect(parseLive2DActToken('happy')).toBeUndefined()
    expect(parseLive2DActToken('<|ACT:emotion=happy|>')).toBeUndefined()
    expect(parseLive2DActToken('<|ACT:emotion=""|>')).toBeUndefined()
    expect(parseLive2DActToken('<|ACT:emotion="happy">')).toBeUndefined()
    expect(parseLive2DActToken('<|ACT:emotion="a" data-x="b"|>')).toBeUndefined()
  })
})
