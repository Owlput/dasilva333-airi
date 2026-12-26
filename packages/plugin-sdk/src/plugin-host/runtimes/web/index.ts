import type { PluginRuntime } from '@proj-airi/plugin-protocol/types'

import type { PluginSource } from '../../core'
import type { PluginPackage } from '../../package'
import type { PolicyState, PolicyStore } from '../../policy'

/**
 * Web runtime (§5.5): no `node:` imports; the same interfaces as the native
 * entry, implemented against web platform access. The core never re-exports
 * this module through native paths, and vice versa.
 */

/**
 * §5.3 — a list-shaped transport. The caller maps its listing to package
 * candidates (manifest data + a module locator); this adapter neither parses
 * manifests nor imports modules. Those remain the host's jobs.
 */
export function createServedSource({ id, category, list }: {
  id: string
  category: 'bundled' | 'user'
  /** Packages only; discovery never validates manifests or executes plugin code (§5.2). */
  list: () => Promise<PluginPackage[]>
}): PluginSource {
  return {
    id,
    category,
    discover: list,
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

/**
 * §5.3 + §9 P5 — the served plugin-tree source over an HTTP endpoint shaped
 * like `apps/server`'s `/api/plugins` (GET list → `{ plugins: [{slug, manifest}] }`,
 * GET `/{slug}/<relpath>` → artifact bytes). Same contract as the disk tree:
 * discovery is manifests-only (§5.2), the entry comes from the shared §4.1
 * grammar (`resolveEntrypointPath`, runtime-keyed), and §5.5 rule 5 holds —
 * the transport differs, the artifact contract is identical.
 */
export function createPluginsApiSource({ id = 'plugins-api', category = 'user', listUrl, artifactUrl, fetchImpl, runtime = 'web' }: {
  id?: string
  /** First-party static listings keep the bundled policy default; the server tree stays `user`. */
  category?: 'bundled' | 'user'
  /** URL of the listing endpoint, e.g. `${origin}/api/plugins`. */
  listUrl: string
  /** Artifact addressing; defaults to this host's `/api/plugins` route shape. */
  artifactUrl?: (slug: string, relpath: string) => string
  fetchImpl?: (url: string) => Promise<{ ok: boolean, json: () => Promise<PluginsApiListing> }>
  runtime?: PluginRuntime
}): ServedPluginsSource {
  const prefix = listUrl.replace(/\/$/, '')
  const urlFor = artifactUrl ?? ((slug: string, relpath: string) => `${prefix}/${encodeURIComponent(slug)}/${relpath}`)
  const fetchList = fetchImpl ?? ((url: string) => globalThis.fetch(url))

  let latest: Array<{ address: string, path: string, slug: string, manifest: unknown }> = []

  const base = createServedSource({
    id,
    category,
    async list(): Promise<PluginPackage[]> {
      try {
        const response = await fetchList(listUrl)
        if (response.ok) {
          const listing = await response.json() as PluginsApiListing
          if (Array.isArray(listing?.plugins)) {
            latest = listing.plugins.map(({ slug, manifest }) => {
              const path = urlFor(slug, '')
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
      return latest.map(({ path, manifest, slug }) => ({
        path,
        manifest,
        module: {
          kind: 'url',
          runtime,
          resolveEntry: (entry: string) => urlFor(slug, entry),
        },
      }))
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
