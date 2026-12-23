/**
 * The directory of model stores.
 *
 * Same shape and same reason as `./provider-contract/registry`: the SDK offers a
 * place to register, not the registrations. A host registers the stores its
 * platform has; a provider may register one it owns; a test lane registers a
 * fake. Nothing here knows a provider or a filesystem.
 *
 * Module-level mutable state is intentional, matching `./runtime` and
 * `./coordinator`: a host configures this once, at import time of its runtime
 * module, before any consumer asks.
 */

import type { ModelStore } from './cache-contract'

const stores = new Map<string, ModelStore>()

/**
 * Register one store, keyed by `store.id`.
 *
 * Registering the same id twice replaces the previous store: a host module that
 * is imported twice (a dev-server reload, two entry points) must end up with one
 * registration rather than a doubled cache size.
 */
export function registerModelStore(store: ModelStore): void {
  stores.set(store.id, store)
}

/** Forget a store. Used by a host tearing its platform down, and by tests. */
export function unregisterModelStore(id: string): void {
  stores.delete(id)
}

/** Every registered store, in registration order. */
export function listModelStores(): ReadonlyArray<ModelStore> {
  return [
    ...stores.values(),
  ]
}

/** One store by id, or `null` when nothing registered it. */
export function getModelStore(id: string): ModelStore | null {
  return stores.get(id) ?? null
}

/**
 * The first store in registration order that claims `modelId`, skipping `except`.
 *
 * A host registering a catch-all store (one scope that holds whatever the other
 * stores do not) asks this instead of listing the exceptions by name, so a store
 * added later is deferred to without the catch-all changing.
 */
export function modelStoreOwning(modelId: string, options: { except?: string } = {}): ModelStore | null {
  for (const store of stores.values()) {
    if (store.id === options.except)
      continue
    try {
      if (store.owns(modelId))
        return store
    }
    catch {
      // A store that cannot answer does not claim the id; the next one may.
    }
  }
  return null
}
