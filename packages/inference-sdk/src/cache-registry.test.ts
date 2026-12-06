import type { ModelStore } from './cache-contract'

import { afterEach, describe, expect, it } from 'vitest'

import { getModelStore, listModelStores, registerModelStore, unregisterModelStore } from './cache-registry'

function store(id: string, measure = 0): ModelStore {
  return {
    id,
    owns: () => true,
    measure: async () => measure,
    has: async () => false,
    clear: async () => {},
  }
}

afterEach(() => {
  for (const registered of listModelStores())
    unregisterModelStore(registered.id)
})

describe('model store registry', () => {
  it('has nothing registered until a host registers something', () => {
    expect(listModelStores()).toEqual([])
    expect(getModelStore('laya')).toBeNull()
  })

  it('returns a store by id', () => {
    registerModelStore(store('laya'))

    expect(getModelStore('laya')?.id).toBe('laya')
  })

  it('keeps registration order', () => {
    registerModelStore(store('transformers'))
    registerModelStore(store('native'))

    expect(listModelStores().map(registered => registered.id)).toEqual(['transformers', 'native'])
  })

  it('replaces a store registered twice under one id', () => {
    // A host module imported twice must not report its cache twice.
    registerModelStore(store('transformers', 1024))
    registerModelStore(store('transformers', 2048))

    expect(listModelStores()).toHaveLength(1)
    expect(getModelStore('transformers')?.measure).toBeTypeOf('function')
  })

  it('forgets a store on unregister', () => {
    registerModelStore(store('native'))
    unregisterModelStore('native')

    expect(getModelStore('native')).toBeNull()
  })
})
