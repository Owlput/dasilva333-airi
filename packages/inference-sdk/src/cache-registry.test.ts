import type { ModelStore } from './cache-contract'

import { afterEach, describe, expect, it } from 'vitest'

import { getModelStore, listModelStores, modelStoreOwning, registerModelStore, unregisterModelStore } from './cache-registry'

function store(id: string, measure = 0, owns: (modelId: string) => boolean = () => true): ModelStore {
  return {
    id,
    owns,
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

describe('modelStoreOwning', () => {
  it('answers the first store in registration order that claims the model', () => {
    registerModelStore(store('first', 0, modelId => modelId === 'shared'))
    registerModelStore(store('second', 0, modelId => modelId === 'shared'))

    expect(modelStoreOwning('shared')?.id).toBe('first')
  })

  it('answers null when nothing claims the model', () => {
    registerModelStore(store('native', 0, modelId => modelId.includes('coreml')))

    expect(modelStoreOwning('Xenova/whisper-small')).toBeNull()
  })

  it('skips the store named by except, so a catch-all defers to its siblings', () => {
    // The shape a host uses: `transformers` holds whatever no other store claims.
    registerModelStore(store('transformers'))
    registerModelStore(store('laya', 0, modelId => modelId.includes('laya')))

    expect(modelStoreOwning('laya-int8', { except: 'transformers' })?.id).toBe('laya')
    expect(modelStoreOwning('Xenova/whisper-small', { except: 'transformers' })).toBeNull()
  })

  it('ignores a store whose owns throws', () => {
    registerModelStore(store('broken', 0, () => {
      throw new TypeError('no answer')
    }))
    registerModelStore(store('laya', 0, modelId => modelId.includes('laya')))

    expect(modelStoreOwning('laya-int8')?.id).toBe('laya')
  })
})
