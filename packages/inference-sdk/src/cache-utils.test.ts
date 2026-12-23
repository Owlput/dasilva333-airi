import type { ModelStore } from './cache-contract'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { listModelStores, registerModelStore, unregisterModelStore } from './cache-registry'
import { clearModelCache, clearSingleModelCache, formatBytes, getModelCacheSize, isModelCached } from './cache-utils'

/** A store of one model, holding nothing by default. Advanced by the test. */
function fakeStore(overrides: Partial<ModelStore> & { id: string }): ModelStore {
  const { id, ...rest } = overrides
  return {
    id,
    owns: () => true,
    measure: async () => 0,
    has: async () => false,
    clear: async () => {},
    ...rest,
  }
}

/** A store operation that fails, for the "one broken backend" cases. */
function unavailable(): never {
  throw new Error('store unavailable')
}

afterEach(() => {
  for (const store of listModelStores())
    unregisterModelStore(store.id)
})

describe('isModelCached', () => {
  it('answers from whichever registered store holds the model', async () => {
    registerModelStore(fakeStore({
      id: 'a',
      has: async () => false,
    }))
    registerModelStore(fakeStore({
      id: 'b',
      has: async () => true,
    }))

    expect(await isModelCached('Xenova/bge-small-en-v1.5')).toBe(true)
  })

  it('is false when no store is registered', async () => {
    expect(await isModelCached('Xenova/bge-small-en-v1.5')).toBe(false)
  })

  it('does not ask a store that does not own the model', async () => {
    const has = vi.fn(async () => true)
    registerModelStore(fakeStore({
      id: 'laya',
      owns: modelId => modelId === 'laya',
      has,
    }))

    expect(await isModelCached('Xenova/bge-small-en-v1.5')).toBe(false)
    expect(has).not.toHaveBeenCalled()
  })

  it('reports no hit when a store throws instead of failing the caller', async () => {
    registerModelStore(fakeStore({
      id: 'broken',
      has: async () => unavailable(),
    }))
    registerModelStore(fakeStore({
      id: 'healthy',
      has: async () => true,
    }))

    expect(await isModelCached('anything')).toBe(true)
  })
})

describe('getModelCacheSize', () => {
  it('sums every registered store', async () => {
    registerModelStore(fakeStore({
      id: 'a',
      measure: async () => 100 * 1024 * 1024,
    }))
    registerModelStore(fakeStore({
      id: 'b',
      measure: async () => 24 * 1024 * 1024,
    }))

    expect(await getModelCacheSize()).toBe(124 * 1024 * 1024)
  })

  it('counts the stores that answered when one throws', async () => {
    registerModelStore(fakeStore({
      id: 'a',
      measure: async () => 1024,
    }))
    registerModelStore(fakeStore({
      id: 'broken',
      measure: async () => unavailable(),
    }))

    expect(await getModelCacheSize()).toBe(1024)
  })
})

describe('clearing', () => {
  it('clears every store when no model is named', async () => {
    const first = vi.fn(async () => {})
    const second = vi.fn(async () => {})
    registerModelStore(fakeStore({ id: 'a', clear: first }))
    registerModelStore(fakeStore({ id: 'b', clear: second }))

    await clearModelCache()

    expect(first).toHaveBeenCalledWith()
    expect(second).toHaveBeenCalledWith()
  })

  it('clears only the stores that own a named model', async () => {
    const owned = vi.fn(async () => {})
    const other = vi.fn(async () => {})
    registerModelStore(fakeStore({
      id: 'laya',
      owns: modelId => modelId === 'laya',
      clear: owned,
    }))
    registerModelStore(fakeStore({
      id: 'transformers',
      owns: modelId => modelId !== 'laya',
      clear: other,
    }))

    await clearSingleModelCache('laya')

    expect(owned).toHaveBeenCalledWith('laya')
    expect(other).not.toHaveBeenCalled()
  })

  it('keeps clearing the others when one store refuses', async () => {
    const healthy = vi.fn(async () => {})
    registerModelStore(fakeStore({
      id: 'broken',
      clear: async () => unavailable(),
    }))
    registerModelStore(fakeStore({ id: 'healthy', clear: healthy }))

    await expect(clearModelCache()).resolves.toBeUndefined()
    expect(healthy).toHaveBeenCalled()
  })
})

describe('formatBytes', () => {
  it('renders the sizes a settings page shows', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB')
    expect(formatBytes(1536 * 1024 * 1024)).toBe('1.5 GB')
  })
})
