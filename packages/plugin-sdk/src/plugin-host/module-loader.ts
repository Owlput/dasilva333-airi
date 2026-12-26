import type { PluginPackageModule } from './package'

/**
 * The executable half of loading, kept apart from package discovery and
 * manifest parsing. Sources provide locators; this module decides how those
 * locators become module namespaces (§5.1).
 */
export interface PluginModuleLoadRequest {
  module: PluginPackageModule | null
  /** The URL resolved from the manifest's runtime entrypoint; null for bundled namespaces. */
  entryUrl: string | null
  /** Package locator for diagnostics only. */
  path: string | null
  /** §8.3: ask for a fresh module evaluation, not a cached namespace. */
  fresh: boolean
}

export interface PluginModuleLoader {
  load: (request: PluginModuleLoadRequest) => Promise<unknown>
}

async function importUrl(url: string): Promise<unknown> {
  // NOTICE: the URL is runtime data. A bare import would make the bundler try to
  // resolve every served/plugin URL at build time (§5.5).
  return await import(/* @vite-ignore */ url)
}

export function createPluginModuleLoader({
  importModule = importUrl,
}: {
  importModule?: (url: string) => Promise<unknown>
} = {}): PluginModuleLoader {
  const reloads = new Map<string, number>()

  return {
    async load({ module, entryUrl, path, fresh }) {
      if (!module) {
        throw new TypeError(`record "${path ?? 'plugin'}" carries no module material (§5.1)`)
      }
      if (module.kind === 'namespace') {
        return await module.load({ fresh })
      }
      if (!entryUrl) {
        throw new Error(`no entrypoint declared for runtime "${module.runtime}" in ${path ?? 'plugin'}`)
      }
      if (!fresh) {
        return await importModule(entryUrl)
      }
      // §8.3: the ESM map keys on the full URL, so a distinct fragment makes
      // the same file a new module. A fragment replaces any existing one.
      const round = (reloads.get(entryUrl) ?? 0) + 1
      reloads.set(entryUrl, round)
      return await importModule(`${entryUrl.split('#')[0]}#plugin-reload-${round}`)
    },
  }
}
