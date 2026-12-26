import type { PluginRuntime } from '@proj-airi/plugin-protocol/types'

import type { DiscoveredRaw, PluginSource } from '../../core'
import type { PolicyState, PolicyStore } from '../../policy'

import { resolveEntrypointPath } from '../../core'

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
        return raw
          ? JSON.parse(raw) as Partial<PolicyState>
          : null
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

/** The listing shape `apps/server`'s `/api/plugins` answers with (handover §9 P5). */
export interface PluginsApiListing {
  plugins: Array<{ slug: string, manifest: unknown }>
}

export interface ServedPluginsSource extends PluginSource {
  /** The last listing accepted; `probe` judges membership against it. */
  entries: () => Array<{ address: string, path: string, slug: string, manifest: unknown }>
}

const MISSING_MARK = 'plugins-api-missing:'

/**
 * §5.3 + §9 P5 — the served plugin-tree source over an HTTP endpoint shaped
 * like `apps/server`'s `/api/plugins` (GET list → `{ plugins: [{slug, manifest}] }`,
 * GET `/{slug}/<relpath>` → artifact bytes). Same contract as the disk tree:
 * discovery is manifests-only (§5.2), the entry comes from the shared §4.1
 * grammar (`resolveEntrypointPath`, runtime-keyed), and §5.5 rule 5 holds —
 * the transport differs, the artifact contract is identical.
 */
export function createPluginsApiSource({ id = 'plugins-api', category = 'user', listUrl, artifactUrl, fetchImpl, runtime = 'web', importImpl }: {
  id?: string
  /** First-party static listings keep the bundled policy default; the server tree stays `user`. */
  category?: 'bundled' | 'user'
  /** URL of the listing endpoint, e.g. `${origin}/api/plugins`. */
  listUrl: string
  /** Artifact addressing; defaults to this host's `/api/plugins` route shape. */
  artifactUrl?: (slug: string, relpath: string) => string
  fetchImpl?: (url: string) => Promise<{ ok: boolean, json: () => Promise<PluginsApiListing> }>
  runtime?: PluginRuntime
  /** Import mechanics are the host's (§5.1); defaults to a native dynamic import of the URL. */
  importImpl?: (url: string) => Promise<unknown>
}): ServedPluginsSource {
  const prefix = listUrl.replace(/\/$/, '')
  const urlFor = artifactUrl ?? ((slug: string, relpath: string) => `${prefix}/${encodeURIComponent(slug)}/${relpath}`)
  const fetchList = fetchImpl ?? ((url: string) => globalThis.fetch(url))
  const loadModule = importImpl ?? (async (url: string) => await import(/* @vite-ignore */ url))

  // NOTICE: `@vite-ignore` is mandatory here too (proven in P2): a bare dynamic
  // import of a runtime URL gets build-time resolution attempts otherwise, and
  // the `new Function` trick has no import callback outside native-ESM hosts.
  let latest: Array<{ address: string, path: string, slug: string, manifest: unknown }> = []
  const reloads = new Map<string, number>()

  const base = createServedSource({
    id,
    category,
    async list(): Promise<Array<{ path: string, manifest: unknown }>> {
      try {
        const response = await fetchList(listUrl)
        if (response.ok) {
          const listing = await response.json() as PluginsApiListing
          if (Array.isArray(listing?.plugins)) {
            latest = listing.plugins.map(({ slug, manifest }) => {
              const entry = resolveEntrypointPath(manifest, runtime)
              // No resolvable entry for this runtime: the record still LISTES
              // (address follows §4.5) and faults at load, like the disk tree (§5.1).
              const path = entry === null
                ? `${MISSING_MARK}${slug}`
                : urlFor(slug, entry)
              const address = typeof (manifest as { id?: unknown } | null)?.id === 'string'
                ? (manifest as { id: string }).id
                : path
              return { address, path, slug, manifest }
            })
          }
        }
        // A failed or non-OK fetch keeps the last known truth: transient errors
        // must not disappearance-sweep records to terminal fault (§7.2).
      }
      catch {
        // Same rule, thrown variant.
      }
      return latest.map(({ path, manifest }) => ({ path, manifest }))
    },
    async importEntry(_manifest, { fresh, path }) {
      if (path.startsWith(MISSING_MARK)) {
        throw new Error(`served record "${path.slice(MISSING_MARK.length)}" declares no ${runtime} entrypoint (§4.1)`)
      }
      if (!fresh) {
        return await loadModule(path)
      }
      // §8.3 reimport: the module map keys on the full URL — a distinct fragment
      // re-executes the entry (the relay's verified trick).
      const round = (reloads.get(path) ?? 0) + 1
      reloads.set(path, round)
      return await loadModule(`${path}#api-reload-${round}`)
    },
  })

  return {
    ...base,
    entries: () => [...latest],
    // §7.2 disappearance for a served tree is list-membership, not filesystem.
    async probe(record: { address: string }) {
      return latest.some(entry => entry.address === record.address)
    },
  }
}
