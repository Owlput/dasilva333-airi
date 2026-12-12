/**
 * MOSS's model store: one OPFS directory holding the reader's files.
 *
 * - `./browser_model_store.js` writes the directory; this module is the read/measure
 *   side the cache panel and the provider page ask about
 * - `mossStore()` is the registered store, or `null` on a host that never installed this plugin
 * - `registerMossStore()` is called by the local provider plugin alongside the engines
 */

import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { getModelStore, registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createOpfsStore } from '@proj-airi/inference-sdk/cache-stores'

/** The store id the registry keys this scope under. */
export const MOSS_STORE_ID = 'moss'

/**
 * The OPFS directory the reader writes. NOTICE: named inside `./browser_model_store.js`,
 * which owns the layout; the slot holds one model at a time.
 */
const MOSS_OPFS_DIR = 'nano-reader-browser-model-store'

/** The model id the store answers for. */
const MOSS_STORE_MODEL_ID = 'moss-tts-nano'

/** `createOpfsStore` is single-slot: either the directory holds a checkpoint or it does not. */
export function createMossModelStore(): ModelStore {
  return createOpfsStore({
    id: MOSS_STORE_ID,
    directory: MOSS_OPFS_DIR,
    owns: modelId => modelId === MOSS_STORE_MODEL_ID,
  })
}

/** Register the MOSS store. Called by the local provider plugin with the other engines. */
export function registerMossStore(): void {
  registerModelStore(createMossModelStore())
}

/** The registered MOSS store, or `null` on a host that never registered one. */
export function mossStore(): ModelStore | null {
  return getModelStore(MOSS_STORE_ID)
}
