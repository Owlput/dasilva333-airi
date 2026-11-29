/**
 * The atlas edits this window has staged, per model.
 *
 * An edit is **not** a setting. It is the pending half of an export: the user swaps a texture, looks at the result on
 * the live model, and either downloads a patched archive or reverts. So it lives in memory rather than in the driver's
 * storage — a staged texture can be several megabytes, and a devtool must not leave one in the record after the window
 * closes.
 *
 * It lives here rather than in the panel because three places need the same answer and none of them own the others:
 *
 *   - the renderer records an edit when a swap succeeds, and **replays** the set after a model load — a `LoadCue` or a
 *     profile change re-parses the archive, which would otherwise put the original textures back and leave the export
 *     list describing a picture the user can no longer see;
 *   - the export reads it to rewrite the archive;
 *   - the panel reads it to decide what "revert" means.
 *
 * Scoped by model id because two models can both have an atlas 3, and a shared map would export one into the other.
 */
import type { ModelId } from '@proj-airi/stage-renderer-sdk'

/** Atlas index → the data URL that replaced it. */
const stagedByModel = new Map<ModelId, Map<number, string>>()

/** A shared empty answer, so a model with no edits allocates nothing on every read. */
const EMPTY: ReadonlyMap<number, string> = new Map()

/** Record that atlas `index` of `modelId` now shows `dataUrl`. Re-recording an index replaces it. */
export function recordAtlasEdit(modelId: ModelId, index: number, dataUrl: string): void {
  const staged = stagedByModel.get(modelId) ?? new Map<number, string>()
  staged.set(index, dataUrl)
  stagedByModel.set(modelId, staged)
}

/**
 * What this window has staged for one model.
 *
 * Returned as the live map, typed read-only: a renderer replaying an edit must not allocate a copy per load, and every
 * caller in this package is the driver's own code.
 */
export function atlasEdits(modelId: ModelId): ReadonlyMap<number, string> {
  return stagedByModel.get(modelId) ?? EMPTY
}

/** Forget every staged edit for one model — what "revert" means to the export. */
export function clearAtlasEdits(modelId: ModelId): void {
  stagedByModel.delete(modelId)
}
