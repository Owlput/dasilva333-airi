/**
 * The cache questions a system answers about local models: is it here, how big is
 * it, drop it.
 *
 * Every answer is an aggregate over the stores registered in `./cache-registry`.
 * This module knows no provider name, no storage layout and no platform API — that
 * is the point of the registry. Adding a provider, or a platform, changes the set
 * of registered stores and nothing here.
 *
 * A store that rejects is treated as a store with no answer: a cache is
 * reporting, and one broken backend must not blank out a settings page or block
 * the others from reporting. That is also why every aggregate awaits stores in
 * turn rather than using `Promise.all` for reads — a rejection would abandon the
 * answers the remaining stores already had.
 */

import type { ModelStore } from './cache-contract'

import { listModelStores } from './cache-registry'

/** The stores that claim `modelId`. */
function storesFor(modelId: string): ReadonlyArray<ModelStore> {
  return listModelStores().filter(store => store.owns(modelId))
}

/** Whether any store holds `modelId`. Never throws. */
export async function isModelCached(modelId: string): Promise<boolean> {
  for (const store of storesFor(modelId)) {
    try {
      if (await store.has(modelId))
        return true
    }
    catch {
      // A store that cannot answer is not a hit; the next one may be.
    }
  }
  return false
}

/** Total bytes held across every registered store. Never throws. */
export async function getModelCacheSize(): Promise<number> {
  let total = 0
  for (const store of listModelStores()) {
    try {
      total += await store.measure()
    }
    catch {
      // Count what the other stores reported.
    }
  }
  return total
}

/** Drop everything every registered store holds. */
export async function clearModelCache(): Promise<void> {
  await Promise.all(listModelStores().map(store => store.clear().catch(() => {})))
}

/**
 * Drop one model, wherever it lives.
 *
 * Each store is asked to clear the id; a store that does not hold it is required
 * to be a no-op, so this needs no ownership guess. Clearing is best-effort for
 * the same reason reads are: a backend that fails leaves its bytes behind, and
 * the caller retries rather than crashing the page.
 */
export async function clearSingleModelCache(modelId: string): Promise<void> {
  await Promise.all(storesFor(modelId).map(store => store.clear(modelId).catch(() => {})))
}

/**
 * Format bytes into a human-readable string (e.g. "512 MB").
 *
 * Presentation, not storage, and kept here because both the SDK's callers and
 * the settings pages that ask the questions above need the same rendering for
 * the answers.
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0)
    return '0 B'

  const units = ['B', 'KB', 'MB', 'GB']
  const k = 1024
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  const value = bytes / k ** i

  return `${value.toFixed(i > 0
    ? 1
    : 0)} ${units[i]}`
}
