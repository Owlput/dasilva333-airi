import type { PoseFrame } from '@proj-airi/inference-sdk/provider-contract'

import { describe, expect, it } from 'vitest'

import { mergePoseFrames } from './merge'

const pose = {
  pose: { landmarks2d: [{ x: 0.1, y: 0.2, z: 0 }] },
}
const hands: NonNullable<PoseFrame['hands']> = [{
  handedness: 'Left',
  landmarks2d: [{ x: 0.3, y: 0.4, z: 0 }],
}]

describe('pose frame merge', () => {
  it('keeps the previous part when the current frame only sampled another tracker', () => {
    const previous: PoseFrame = { t: 100, width: 640, height: 480, ...pose }
    const next: PoseFrame = { t: 133, width: 640, height: 480, hands }

    expect(mergePoseFrames(previous, next)).toEqual({
      t: 133,
      width: 640,
      height: 480,
      ...pose,
      hands,
    })
  })

  it('replaces a part when the current frame reports it without detections', () => {
    const previous: PoseFrame = { t: 100, width: 640, height: 480, ...pose }
    const next: PoseFrame = {
      t: 133,
      width: 640,
      height: 480,
      pose: { landmarks2d: [], worldLandmarks: [] },
    }

    expect(mergePoseFrames(previous, next).pose).toEqual({ landmarks2d: [], worldLandmarks: [] })
  })
})
