/**
 * The keyed storage AIRI gives one provider: its own namespace, nothing else.
 *
 * A provider keeps its profiles itself — it validates them against its own
 * declaration and decides its own key layout. What it cannot do alone is find a
 * place to put them, so this is the whole of what AIRI offers: `get`, `set`,
 * `remove`, `keys`, already scoped. The prefix lives here and is never handed out, so
 * one provider cannot read, list or delete another's values even if it guesses a key.
 *
 * Stored as JSON strings under `settings/provider-store/<providerId>/<key>`; a key
 * that is not valid JSON reads as absent rather than throwing in a settings page.
 */

import type { ProviderStorage } from '@proj-airi/inference-sdk/provider-contract'

/** The namespace every provider store lives under, and the one `docs/data-catalog.md` lists. */
const ROOT = 'settings/provider-store'

function prefixFor(providerId: string): string {
  return `${ROOT}/${providerId}/`
}

function backing(): Storage | undefined {
  return typeof localStorage === 'undefined'
    ? undefined
    : localStorage
}

/**
 * One provider's storage.
 *
 * The returned object is cheap and stateless; call it wherever a provider needs it,
 * including from inside the provider after it was handed one at construction.
 */
export function createProviderStorage(providerId: string): ProviderStorage {
  const prefix = prefixFor(providerId)

  return {
    async get<T>(key: string): Promise<T | undefined> {
      const raw = backing()?.getItem(prefix + key)
      if (raw === undefined || raw === null)
        return undefined
      try {
        return JSON.parse(raw) as T
      }
      catch {
        return undefined
      }
    },

    async set<T>(key: string, value: T): Promise<void> {
      backing()?.setItem(prefix + key, JSON.stringify(value))
    },

    async remove(key: string): Promise<void> {
      backing()?.removeItem(prefix + key)
    },

    async keys(): Promise<string[]> {
      const storage = backing()
      if (!storage)
        return []

      const keys: string[] = []
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index)
        if (key?.startsWith(prefix))
          keys.push(key.slice(prefix.length))
      }
      return keys
    },
  }
}
