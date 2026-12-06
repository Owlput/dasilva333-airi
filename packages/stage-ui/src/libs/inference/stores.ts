/**
 * The model stores this host has: which scopes exist, what they are called, and
 * which model ids each one answers for.
 *
 * The SDK owns the machinery — `ModelStore`, the registry, and the generic
 * implementations in `@proj-airi/inference-sdk/cache-stores` — because a test
 * lane needs the same code. What is left here is the one thing only a deployment
 * knows: the names. A store id is a spawn-slot-like fact about this host, the
 * same way the engine directory in `engines.ts` is.
 *
 * Where an engine already names its own scope (`laya`) the constant is imported,
 * not restated; where the writer is a worker module that cannot be pulled into
 * this bundle (`needle`, `web-llm`, `web-rwkv`, MOSS's vendored reader) the name
 * is repeated with a NOTICE naming the writer.
 *
 * `transformers-cache` is the one scope no engine owns: seven of them share it,
 * so the host is the only side that can account for it once.
 */

import { LAYA_CACHE_NAME } from '@proj-airi/inference-onnxruntime/laya/engine'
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
 * The Web-RWKV worker's single-checkpoint OPFS slot.
 *
 * NOTICE: duplicated from `plugins/inference-web-rwkv/src/web-rwkv/cache.ts`,
 * which owns the directory; that module is the worker's OPFS IO and is not
 * importable here without dragging it into the main-thread bundle.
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
 * Register every store this host has.
 *
 * Called once at module scope, from the barrel, after `./runtime` has injected
 * the native bridge — the stores read through that bridge lazily, so ordering is
 * a courtesy rather than a requirement.
 */
export function registerHostModelStores(): void {
  registerModelStore(createCacheStorageStore({
    id: 'transformers',
    cacheName: TRANSFORMERS_CACHE_NAME,
    owns: transformersOwns,
    requiredShards: [{ modelId: 'moondream2', shards: ['decoder_model_merged', 'vision_encoder', 'embed_tokens'] }],
  }))
  registerModelStore(createCacheStorageStore({
    id: 'laya',
    cacheName: LAYA_CACHE_NAME,
    owns: modelId => modelId.includes('laya'),
    wholeCache: true,
  }))
  registerModelStore(createCacheStorageStore({
    id: 'needle',
    cacheName: NEEDLE_CACHE_NAME,
    owns: modelId => modelId.includes('needle'),
    wholeCache: true,
  }))
  registerModelStore(createWebLlmStore({ cacheNames: WEB_LLM_CACHE_NAMES, modelId: 'web-llm' }))
  registerModelStore(createOpfsStore({
    id: 'moss',
    directory: MOSS_OPFS_DIR,
    owns: modelId => modelId === 'moss-tts-nano',
  }))
  registerModelStore(createWebRwkvStore({ directory: WEB_RWKV_OPFS_DIR, slotModelId: 'web-rwkv' }))
  registerModelStore(createNativeStore({ markers: NATIVE_MODEL_MARKERS }))
}

registerHostModelStores()
