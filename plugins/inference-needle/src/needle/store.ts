/**
 * Needle's asset cache, registered with the SDK cache registry.
 *
 * - `./worker` prepares one 14 MB WASM bundle into Cache Storage; this module is the
 *   read/measure/clear side a settings row asks about
 * - `needleStore()` is the registered store, or `null` on a host that never installed this plugin
 * - `registerNeedleStore()` is called by the local provider plugin alongside the engines
 */

import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { getModelStore, registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createCacheStorageStore } from '@proj-airi/inference-sdk/cache-stores'

/** The store id the registry keys this scope under. */
export const NEEDLE_STORE_ID = 'needle'

/**
 * The Cache Storage scope the worker fills. NOTICE: `./worker` names the same scope and
 * cannot be imported here without loading the worker into the main thread.
 */
const NEEDLE_CACHE_NAME = 'needle-cache'

/** `wholeCache`: the scope holds this one bundle, so any entry means "cached". */
export function createNeedleModelStore(): ModelStore {
  return createCacheStorageStore({
    id: NEEDLE_STORE_ID,
    cacheName: NEEDLE_CACHE_NAME,
    owns: modelId => modelId.includes('needle'),
    wholeCache: true,
  })
}

/** Register the Needle store. Called by the local provider plugin with the other engines. */
export function registerNeedleStore(): void {
  registerModelStore(createNeedleModelStore())
}

/** The registered Needle store, or `null` on a host that never registered one. */
export function needleStore(): ModelStore | null {
  return getModelStore(NEEDLE_STORE_ID)
}
