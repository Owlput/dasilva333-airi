import type { ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { getModelStore, registerModelStore, unregisterModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import './stores'

/**
 * The stores this host registers, tested against a fake Cache Storage.
 *
 * `./stores` registers at import time, so importing it is also the thing under
 * test: every assertion below reads a store through the SDK's registry, which is
 * the only path a settings page has.
 */

interface FakeCache {
  keys: () => Promise<Array<{ url: string }>>
  match: (request: unknown) => Promise<Response | undefined>
  put: () => Promise<void>
  delete: () => Promise<boolean>
}

let entries: string[] = []

function fakeCache(): FakeCache {
  return {
    keys: async () => entries.map(url => ({ url })),
    match: async request => entries.includes(String(request))
      ? new Response('x')
      : undefined,
    put: async () => {},
    delete: async () => true,
  }
}

const originalCaches = globalThis.caches

beforeEach(() => {
  entries = []
  globalThis.caches = {
    open: async () => fakeCache(),
    has: async () => true,
    delete: async () => true,
  } as CacheStorage
})

afterEach(() => {
  if (originalCaches !== undefined)
    globalThis.caches = originalCaches
  else
    delete (globalThis as { caches?: CacheStorage }).caches
  vi.restoreAllMocks()
})

describe('registered stores', () => {
  it('registers the scopes this host owns', () => {
    expect(getModelStore('transformers')?.id).toBe('transformers')
    expect(getModelStore('native')?.id).toBe('native')
  })

  it('leaves an engine scope to the engine that registers it', () => {
    // `./stores` names no engine: whatever a plugin registered is the answer.
    expect(getModelStore('laya')).toBeNull()
    expect(getModelStore('web-llm')).toBeNull()
  })

  it('answers only for the model ids each store owns', () => {
    expect(getModelStore('transformers')?.owns('Xenova/whisper-small')).toBe(true)
    expect(getModelStore('native')?.owns('coreml-gemma')).toBe(true)
    expect(getModelStore('transformers')?.owns('coreml-gemma')).toBe(false)
    expect(getModelStore('transformers')?.owns('https://huggingface.co/x/y.onnx')).toBe(false)
  })

  it('defers to a store another package registers', () => {
    // The shared scope holds whatever no other store claims, so a scope registered
    // later is answered by its owner without this host knowing its name.
    const engine: ModelStore = {
      id: 'engine-scope',
      owns: modelId => modelId.includes('laya'),
      measure: async () => 0,
      has: async () => false,
      clear: async () => {},
    }

    registerModelStore(engine)
    try {
      expect(getModelStore('transformers')?.owns('laya-int8')).toBe(false)
      expect(getModelStore('transformers')?.owns('Xenova/whisper-small')).toBe(true)
    }
    finally {
      unregisterModelStore(engine.id)
    }
  })
})

describe('the transformers store', () => {
  const store = () => getModelStore('transformers')

  it('reports a single-shard model cached when one entry names it', async () => {
    entries = ['https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main/onnx/model_quantized.onnx']
    expect(await store()?.has('Xenova/bge-small-en-v1.5')).toBe(true)
  })

  it('refuses a partial moondream2 download', async () => {
    entries = [
      'https://huggingface.co/Xenova/moondream2/resolve/main/config.json',
      'https://huggingface.co/Xenova/moondream2/resolve/main/onnx/decoder_model_merged_q4.onnx',
      'https://huggingface.co/Xenova/moondream2/resolve/main/onnx/embed_tokens.onnx',
      // vision_encoder is missing
    ]
    expect(await store()?.has('Xenova/moondream2')).toBe(false)
  })

  it('reports moondream2 cached once all three shards are present', async () => {
    entries = [
      'https://huggingface.co/Xenova/moondream2/resolve/main/config.json',
      'https://huggingface.co/Xenova/moondream2/resolve/main/onnx/decoder_model_merged_q4.onnx',
      'https://huggingface.co/Xenova/moondream2/resolve/main/onnx/embed_tokens.onnx',
      'https://huggingface.co/Xenova/moondream2/resolve/main/onnx/vision_encoder_quantized.onnx',
    ]
    expect(await store()?.has('Xenova/moondream2')).toBe(true)
  })

  it('is empty when nothing is cached', async () => {
    expect(await store()?.has('Xenova/moondream2')).toBe(false)
  })
})
