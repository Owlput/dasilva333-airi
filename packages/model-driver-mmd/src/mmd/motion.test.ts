/**
 * Motion bookkeeping rules (mmd/motion.ts): duration rounding, VMD playability, and the play-decision table.
 *
 * The playability table is the one place the driver converts "three-stdlib handed us a camera VMD" into a
 * user-facing refusal, and the decision table encodes the loop-echo rule the cue layer depends on — both are
 * pure, both fail confusingly when drifted.
 */
import { describe, expect, it } from 'vitest'

import {
  clipDurationMs,
  clipPlayability,
  CROSSFADE_SECONDS,
  motionPlayDecision,
  PLACEHOLDER_CLIP_DURATION,
  PLACEHOLDER_CLIP_NAME,
} from './motion'

describe('clipDurationMs', () => {
  it('rounds seconds to whole milliseconds and floors at 1', () => {
    expect(clipDurationMs({ duration: 2.512 })).toBe(2512)
    expect(clipDurationMs({ duration: 0 })).toBe(1)
  })
})

describe('clipPlayability', () => {
  it('accepts a clip with bone tracks', () => {
    expect(clipPlayability({
      tracks: [
        { name: 'bone.x' },
      ],
    })).toEqual({ playable: true })
  })

  it('refuses a camera/light-only VMD (no tracks array at all)', () => {
    const result = clipPlayability({ name: 'camera' })
    expect(result.playable).toBe(false)
    expect(result.playable ? '' : result.reason).toMatch(/camera\/light only/)
  })

  it('refuses the 0-track rig mismatch with the message that explains bone names', () => {
    const result = clipPlayability({ tracks: [] })
    expect(result.playable).toBe(false)
    expect(result.playable ? '' : result.reason).toMatch(/do not match/)
  })

  it('refuses null and non-objects (the loader can hand back undefined)', () => {
    expect(clipPlayability(undefined).playable).toBe(false)
    expect(clipPlayability('clip').playable).toBe(false)
  })
})

describe('the placeholder clip', () => {
  it('carries the legacy name and an unloopable duration', () => {
    expect(PLACEHOLDER_CLIP_NAME).toBe('__mmd_empty__')
    expect(PLACEHOLDER_CLIP_DURATION).toBe(Number.MAX_SAFE_INTEGER)
  })
})

describe('motionPlayDecision', () => {
  it('refuses to play an unregistered name in every repeat mode', () => {
    expect(motionPlayDecision(false, false)).toEqual({ registered: false, reportsFinish: false })
    expect(motionPlayDecision(false, true)).toEqual({ registered: false, reportsFinish: false })
  })

  it('reports finish for a one-shot and never for a loop', () => {
    expect(motionPlayDecision(true, false)).toEqual({ registered: true, reportsFinish: true })
    expect(motionPlayDecision(true, true)).toEqual({ registered: true, reportsFinish: false })
  })
})

describe('module constants', () => {
  it('keeps the legacy crossfade', () => {
    expect(CROSSFADE_SECONDS).toBe(0.4)
  })
})
