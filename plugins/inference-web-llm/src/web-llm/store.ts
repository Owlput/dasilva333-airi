/**
 * WebLLM's model cache, registered with the SDK cache registry.
 *
 * - `createWebLlmModelStore()` covers the Cache Storage scopes the worker writes weights,
 *   libraries and config into, plus the IndexedDB url index that names them
 * - `webLlmStore()` is the registered store, or `null` on a host that never installed this plugin
 * - `registerWebLlmStore()` is called by the local provider plugin alongside the engines
 */

import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { getModelStore, registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createWebLlmStore } from '@proj-airi/inference-sdk/cache-stores'

/** The store id the registry keys this scope under. */
export const WEB_LLM_STORE_ID = 'web-llm'

/** NOTICE: `./worker.ts` names the same three scopes when it evicts them. */
export const WEB_LLM_CACHE_NAMES = ['webllm/model', 'webllm/wasm', 'webllm/config'] as const

/** The scopes are shared by every WebLLM model, so the store answers as a whole. */
export function createWebLlmModelStore(): ModelStore {
  return createWebLlmStore({
    cacheNames: WEB_LLM_CACHE_NAMES,
    modelId: WEB_LLM_STORE_ID,
  })
}

/** Register the WebLLM store. Called by the local provider plugin with the other engines. */
export function registerWebLlmStore(): void {
  registerModelStore(createWebLlmModelStore())
}

/** The registered WebLLM store, or `null` on a host that never registered one. */
export function webLlmStore(): ModelStore | null {
  return getModelStore(WEB_LLM_STORE_ID)
}
