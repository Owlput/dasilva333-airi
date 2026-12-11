/**
 * Model cache stores this host registers with the SDK cache registry.
 *
 * - a store id is a host fact; a name owned by a worker module is repeated under a NOTICE
 * - `transformers-cache` is shared by seven engines and registered once
 * - a provider declares its store via `ProviderDefinition.cache`; no provider ids are here
 * - Laya registers its own store alongside its download code
 * - all stores register at module scope from the barrel (`./index.ts`)
 */

import { registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import {
  createCacheStorageStore,
  createNativeStore,
  createOpfsStore,
  createWebLlmStore,
  createWebRwkvStore,
} from '@proj-airi/inference-sdk/cache-stores'

/** transformers.js / ONNX Runtime's own scope, shared by every transformers engine. */
const TRANSFORMERS_CACHE_NAME = 'transformers-cache'
/**
 * The Web-RWKV worker's single-checkpoint OPFS slot. NOTICE: duplicated from
 * `plugins/inference-web-rwkv/src/web-rwkv/cache.ts`, which owns the directory and cannot
 * be imported here without dragging the worker into the main-thread bundle.
 */
const WEB_RWKV_OPFS_DIR = 'web-rwkv'
/** NOTICE: named inside MOSS's vendored reader (`moss/browser_model_store.js`). */
const MOSS_OPFS_DIR = 'nano-reader-browser-model-store'
/** NOTICE: `web-llm/worker.ts` names the same three scopes when it evicts them. */
const WEB_LLM_CACHE_NAMES = ['webllm/model', 'webllm/wasm', 'webllm/config'] as const
/** NOTICE: `needle/worker.ts` caches into this scope. */
const NEEDLE_CACHE_NAME = 'needle-cache'

/** Model ids the iOS plugin holds; the app's native bridge is the only reader. */
const NATIVE_MODEL_MARKERS = ['coreml', 'Gemma-4-E2B', 'okayuji', 'aoiandroid'] as const

function transformersOwns(modelId: string): boolean {
  if (NATIVE_MODEL_MARKERS.some(marker => modelId.includes(marker)))
    return false
  if (modelId === 'moss-tts-nano' || modelId === 'web-llm' || modelId === 'web-rwkv')
    return false
  if (modelId.includes('laya') || modelId.includes('needle'))
    return false
  if (modelId.startsWith('http'))
    return false
  return true
}

/**
 * Register every store this host has. Called once at module scope from the barrel, after
 * `./runtime` injects the native bridge; the stores read that bridge lazily.
 */
export function registerHostModelStores(): void {
  registerModelStore(createCacheStorageStore({
    id: 'transformers',
    cacheName: TRANSFORMERS_CACHE_NAME,
    owns: transformersOwns,
    requiredShards: [{ modelId: 'moondream2', shards: ['decoder_model_merged', 'vision_encoder', 'embed_tokens'] }],
  }))
  registerModelStore(createCacheStorageStore({
    id: 'needle',
    cacheName: NEEDLE_CACHE_NAME,
    owns: modelId => modelId.includes('needle'),
    wholeCache: true,
  }))
  registerModelStore(createWebLlmStore({
    cacheNames: WEB_LLM_CACHE_NAMES,
    modelId: 'web-llm',
  }))
  registerModelStore(createOpfsStore({
    id: 'moss',
    directory: MOSS_OPFS_DIR,
    owns: modelId => modelId === 'moss-tts-nano',
  }))
  registerModelStore(createWebRwkvStore({
    directory: WEB_RWKV_OPFS_DIR,
    slotModelId: 'web-rwkv',
  }))
  registerModelStore(createNativeStore({
    markers: NATIVE_MODEL_MARKERS,
  }))
}

registerHostModelStores()
