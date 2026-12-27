/**
 * Model cache stores this host registers with the SDK cache registry.
 *
 * - the host registers only the transformers.js library scope; a provider owns its own
 *   cache scope and registers it from its package
 * - an engine registers its own scope from its package; `transformers` yields to any store
 *   that claims a model, so a scope added later needs no change here
 * - `transformers-cache` is shared by every transformers.js engine, so it is registered once
 * - all stores register at module scope from the barrel (`./index.ts`)
 */

import { modelStoreOwning, registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createCacheStorageStore } from '@proj-airi/inference-sdk/cache-stores'

/** The id this host's shared transformers.js scope is keyed under. */
const TRANSFORMERS_STORE_ID = 'transformers'

/** transformers.js / ONNX Runtime's own scope, shared by every transformers engine. */
const TRANSFORMERS_CACHE_NAME = 'transformers-cache'

/**
 * Whether the shared transformers.js scope is the one holding `modelId`.
 *
 * It is the scope of last resort: a URL or a model another registered store claims
 * belongs to that store, not to transformers.js.
 */
function transformersOwns(modelId: string): boolean {
  if (modelId.startsWith('http'))
    return false
  return modelStoreOwning(modelId, { except: TRANSFORMERS_STORE_ID }) === null
}

/**
 * Register every store this host owns. Called once at module scope from the barrel.
 */
export function registerHostModelStores(): void {
  registerModelStore(createCacheStorageStore({
    id: TRANSFORMERS_STORE_ID,
    cacheName: TRANSFORMERS_CACHE_NAME,
    owns: transformersOwns,
    requiredShards: [
      {
        modelId: 'moondream2',
        shards: ['decoder_model_merged', 'vision_encoder', 'embed_tokens'],
      },
    ],
  }))
}

registerHostModelStores()
