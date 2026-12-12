/**
 * Web-RWKV's checkpoint cache, registered with the SDK cache registry.
 *
 * - `./cache` writes one converted checkpoint into the OPFS slot; this module is the
 *   read/measure/clear side a settings row asks about
 * - `webRwkvStore()` is the registered store, or `null` on a host that never installed this plugin
 * - `registerWebRwkvStore()` is called by the local provider plugin alongside the engines
 */

import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { getModelStore, registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createWebRwkvStore } from '@proj-airi/inference-sdk/cache-stores'

import { WEB_RWKV_CACHE_DIR } from './cache'

/** The store id the registry keys this scope under. */
export const WEB_RWKV_STORE_ID = 'web-rwkv'

/** One slot addressed by the hash of a model URL, so `has` answers per URL-entry. */
export function createWebRwkvModelStore(): ModelStore {
  return createWebRwkvStore({
    directory: WEB_RWKV_CACHE_DIR,
    slotModelId: WEB_RWKV_STORE_ID,
  })
}

/** Register the Web-RWKV store. Called by the local provider plugin with the other engines. */
export function registerWebRwkvStore(): void {
  registerModelStore(createWebRwkvModelStore())
}

/** The registered Web-RWKV store, or `null` on a host that never registered one. */
export function webRwkvStore(): ModelStore | null {
  return getModelStore(WEB_RWKV_STORE_ID)
}
