import type { PoseFrame } from '@proj-airi/inference-sdk/provider-contract'

/**
 * Keep the last result for a tracker that was not sampled on this frame.
 * A requested tracker that detected nothing supplies an empty result and does
 * replace its previous value.
 */
export function mergePoseFrames(
  previous: PoseFrame | undefined,
  next: PoseFrame,
): PoseFrame {
  return {
    t: next.t,
    width: next.width,
    height: next.height,
    pose: next.pose ?? previous?.pose,
    hands: next.hands ?? previous?.hands,
    face: next.face ?? previous?.face,
  }
}
