import type { DslMotionGroup } from '@proj-airi/live2d-runtime'

import { captureDslGroups } from '@proj-airi/live2d-runtime'

/**
 * Latest DSL groups captured straight from a manifest's raw `FileReferences.Motions`,
 * stashed by `ZipLoader.createSettings` before `ZipLoader.unzip` sanitizes them away.
 * Model.vue consumes + clears this immediately after Live2DModel load.
 */
let pendingDslGroups: DslMotionGroup[] = []

/** Called by `ZipLoader.createSettings`. Stores the pre-sanitize motion groups. */
export function registerDslGroupsFromManifest(motions: unknown): void {
  pendingDslGroups = captureDslGroups(motions)
}

/** Returns the stashed groups and clears the stash (one-shot per model load). */
export function consumePendingDslGroups(): DslMotionGroup[] {
  const groups = pendingDslGroups
  pendingDslGroups = []
  return groups
}
