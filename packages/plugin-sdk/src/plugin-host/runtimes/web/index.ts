import type { DiscoveredRaw, PluginSource } from '../../core'
import type { PolicyState, PolicyStore } from '../../policy'

/**
 * Web runtime (§5.5): no `node:` imports; the same interfaces as the native
 * entry, implemented against web platform access. The core never re-exports
 * this module through native paths, and vice versa.
 */

/**
 * §5.3 — web discovery requires an HTTP endpoint provided by the hosting
 * side; how that endpoint discovers and serves plugins is outside this
 * contract. This source is the seam: the app supplies the manifest list
 * (fetched at boot — manifests are discovery data, §5.4) and the byte
 * acquisition mechanics for each entry.
 */
export function createServedSource({ id, category, list, importEntry }: {
  id: string
  category: 'bundled' | 'user'
  /** Lists `{ path, manifest }` — manifests only; discovery never executes (§5.2). */
  list: () => Promise<Array<{ path: string, manifest: unknown }>>
  /** The host decides import mechanics (URL, module map); `fresh` busts caches (§8.3). */
  importEntry: (manifest: unknown, options: { fresh: boolean, path: string }) => Promise<unknown>
}): PluginSource {
  return {
    id,
    category,
    async discover(): Promise<DiscoveredRaw[]> {
      const served = await list()
      return served.map(({ path, manifest }) => ({
        path,
        manifest,
        byteHandle: async ({ fresh = false }: { fresh?: boolean } = {}) => await importEntry(manifest, { fresh, path }),
      }))
    },
    // Disappearance detection is a filesystem concept; a served listing is
    // re-fetched on rescan instead (§5.3 — no probe).
  }
}

/** A policy store over `Storage` (localStorage on web) — persistence is platform access (§5.5). */
export function createStoragePolicyStore(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string): PolicyStore {
  return {
    async load() {
      try {
        const raw = storage.getItem(key)
        return raw ? JSON.parse(raw) as Partial<PolicyState> : null
      }
      catch {
        return null
      }
    },
    async save(data) {
      storage.setItem(key, JSON.stringify(data))
    },
  }
}
