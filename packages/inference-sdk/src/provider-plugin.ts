/**
 * The contract between a provider package and the app that loads it.
 *
 * A package exports one plugin from `src/plugin.ts`:
 *
 *   export default defineProviderPlugin({
 *     id: 'provider-local',
 *     providers: listProviders(),
 *     install: host => host.addService('streamInputTranscription', streamWebSpeechAPITranscription),
 *   })
 *
 * The app collects every plugin and installs them into one host, either eagerly:
 *
 *   installProviderPlugins(import.meta.glob('.../provider-*\/src/plugin.ts', { eager: true }), createInferenceHost())
 *
 * or by pulling the modules when the app needs a catalogue:
 *
 *   pullProviderPlugins(import.meta.glob('.../provider-*\/src/plugin.ts'), createInferenceHost())
 *
 * `install` is synchronous and runs when the plugin arrives, so a lazily pulled plugin
 * installs after boot. A catalogue built by pulling is exactly what the loaders yielded:
 * nothing a plugin did not hand over exists.
 */

/** Bumped when a member below changes incompatibly; the host skips other versions. */
export const PROVIDER_PLUGIN_API = 1

/** The owner recorded for contributions from non-plugin installers: app code, tests, harnesses. */
const DEFAULT_SERVICE_OWNER = 'app'

/**
 * Services a plugin may implement for the host: streaming transcription over a live
 * stream, the embedding status sink, the embedding worker, and motion export to VRMA.
 */
export type ProviderPluginService
  = | 'streamInputTranscription'
    | 'configureEmbeddingStatusSink'
    | 'embeddingSearchWorker'
    | 'exportMotionToVRMA'

/** App state a vendor definition may ask about. Every member is optional. */
export interface ProviderSessionRuntime {
  /** A stable id for the UI session the user is looking at. */
  sessionId?: () => string | undefined
  /** Renew a credential the service rejected, answering what the retry should carry. */
  refreshCredential?: (providerId: string) => Promise<string | undefined>
  /** A credential the app already holds for another provider. */
  sharedCredential?: (providerId: string) => Promise<string | undefined> | string | undefined
}

/** What the app implements. One instance per app; `createInferenceHost` builds the shipped one. */
export interface ProviderPluginHost<TProvider = unknown> {
  /**
   * Add catalogue entries, deduplicated by id, in the order the plugins are installed.
   * `owner` identifies the contributing record, so a disable can withdraw exactly that
   * record's entries — a rejected duplicate is recorded as a collision, never installed.
   */
  addProviders: (providers: TProvider[], owner?: string) => void
  /**
   * Register a service implementation; `readProviderPluginService` reads it back.
   * `owner` identifies the contributing record (plugin id or plugin address) so a
   * disable can withdraw exactly that owner's services — a later call wins.
   */
  addService: (service: ProviderPluginService, implementation: unknown, owner?: string) => void
  /** App state a vendor may ask for. */
  readonly session: ProviderSessionRuntime
}

/** One provider package, as the app sees it. */
export interface ProviderPlugin<TProvider = unknown> {
  apiVersion: number
  /** Package name without the scope, for logs and ordering. */
  id: string
  /** The definitions this plugin contributes. */
  providers: TProvider[]
  /** Wire host capabilities and vendor runtime hooks. Called once, after `providers`. */
  install?: (host: ProviderPluginHost<TProvider>) => void
}

/** Author a plugin. Pins `apiVersion` to the one this SDK speaks. */
export function defineProviderPlugin<TProvider>(
  plugin: Omit<ProviderPlugin<TProvider>, 'apiVersion'>,
): ProviderPlugin<TProvider> {
  return { apiVersion: PROVIDER_PLUGIN_API, ...plugin }
}

/** Structural check for a module the host did not author. */
export function isProviderPlugin(value: unknown): value is ProviderPlugin {
  if (typeof value !== 'object' || value === null)
    return false
  const candidate = value as Partial<ProviderPlugin>
  return typeof candidate.apiVersion === 'number'
    && typeof candidate.id === 'string'
    && Array.isArray(candidate.providers)
}

function pluginOf(module: unknown): ProviderPlugin | undefined {
  if (isProviderPlugin(module))
    return module
  if (typeof module === 'object' && module !== null && isProviderPlugin((module as { default?: unknown }).default))
    return (module as { default: ProviderPlugin }).default
  return undefined
}

/** Every plugin in an `import.meta.glob` result, sorted by id. */
export function providerPluginsOf(modules: Record<string, unknown>): ProviderPlugin[] {
  const plugins: ProviderPlugin[] = []
  for (const module of Object.values(modules)) {
    const plugin = pluginOf(module)
    if (plugin)
      plugins.push(plugin)
  }
  return plugins.sort((left, right) => left.id.localeCompare(right.id))
}

export interface ProviderPluginInstallResult<TProvider = unknown> {
  installed: ProviderPlugin<TProvider>[]
  /** Plugins whose `apiVersion` this host does not speak. */
  skipped: ProviderPlugin<TProvider>[]
}

/** Add every plugin's providers to `host`, then run its `install`. */
export function installProviderPlugins<TProvider>(
  modules: Record<string, unknown>,
  host: ProviderPluginHost<TProvider>,
): ProviderPluginInstallResult<TProvider> {
  const installed: ProviderPlugin<TProvider>[] = []
  const skipped: ProviderPlugin<TProvider>[] = []

  for (const plugin of providerPluginsOf(modules) as ProviderPlugin<TProvider>[]) {
    if (installProviderPlugin(plugin, host, plugin.id))
      installed.push(plugin)
    else
      skipped.push(plugin)
  }

  return { installed, skipped }
}

/**
 * Install exactly one plugin, tagging everything it contributes with `owner` — the
 * record the platform handed over (`info.address`) or the plugin's own id on the
 * direct-pull path. Returns false when this host does not speak the plugin's apiVersion.
 */
export function installProviderPlugin<TProvider>(
  plugin: ProviderPlugin<TProvider>,
  host: ProviderPluginHost<TProvider>,
  owner: string,
): boolean {
  if (plugin.apiVersion !== PROVIDER_PLUGIN_API)
    return false

  host.addProviders(plugin.providers, owner)
  // The install sees a host that defaults this record as the owner of anything it
  // registers: contributions are withdrawable with the record (per-record ownership).
  plugin.install?.(withRecordScoping(host, owner))
  return true
}

/** The host a plugin's `install` receives: same surface, contributions tagged with `owner`. */
function withRecordScoping<TProvider>(host: ProviderPluginHost<TProvider>, owner: string): ProviderPluginHost<TProvider> {
  return {
    // `session` is a live getter on the app's host; keep it live, do not snapshot it.
    get session() {
      return host.session
    },
    addProviders: (providers, providerOwner) => host.addProviders(providers, providerOwner ?? owner),
    addService: (service, implementation, serviceOwner) => host.addService(service, implementation, serviceOwner ?? owner),
  }
}

/** The destination-side catalogue: install-order entries, owner per id, refusals logged. */
export interface ProviderPluginRegistry<TProvider extends { id: string }> {
  /** The host handed to plugin installs and platform hand-offs alike. */
  host: ProviderPluginHost<TProvider>
  /** Current catalogue, in install order. A copy: readers never mutate it. */
  providers: () => TProvider[]
  /** Which record owns a catalogue id. */
  ownerOf: (id: string) => string | undefined
  /**
   * Withdraw a record's contribution: its catalogue entries leave the list and its
   * services are dropped. Ids another record won first are not touched.
   */
  removeByOwner: (owner: string) => number
  /** Duplicate ids refused at install (first-wins): who kept it, who offered it. */
  collisions: () => Array<{ id: string, kept: string, rejected: string }>
}

/**
 * The provider catalogue with per-record ownership. Two installs offering the same id:
 * first wins, the second is refused and recorded as a collision — the catalogue is a
 * merged view, not a last-write-wins map.
 */
export function createProviderPluginRegistry<TProvider extends { id: string }>(options: {
  session: ProviderSessionRuntime | (() => ProviderSessionRuntime)
  onCatalogueChange?: () => void
}): ProviderPluginRegistry<TProvider> {
  const catalogue: TProvider[] = []
  const owners = new Map<string, string>()
  const refused: Array<{ id: string, kept: string, rejected: string }> = []

  const host: ProviderPluginHost<TProvider> = {
    get session() {
      return typeof options.session === 'function'
        ? options.session()
        : options.session
    },
    addProviders(providers, owner = DEFAULT_SERVICE_OWNER) {
      let added = false
      for (const definition of providers) {
        const kept = owners.get(definition.id)
        if (kept !== undefined) {
          refused.push({ id: definition.id, kept, rejected: owner })
          continue
        }
        owners.set(definition.id, owner)
        catalogue.push(definition)
        added = true
      }
      if (added)
        options.onCatalogueChange?.()
    },
    addService: (service, implementation, owner) => setProviderPluginService(service, implementation, owner),
  }

  return {
    host,
    providers: () => [...catalogue],
    ownerOf: id => owners.get(id),
    collisions: () => [...refused],
    removeByOwner(owner) {
      const kept = catalogue.filter(definition => owners.get(definition.id) !== owner)
      const removed = catalogue.length - kept.length
      if (removed > 0) {
        catalogue.length = 0
        catalogue.push(...kept)
        for (const [id, entryOwner] of [
          ...owners.entries(),
        ]) {
          if (entryOwner === owner)
            owners.delete(id)
        }
        options.onCatalogueChange?.()
      }
      withdrawProviderPluginServices(owner)
      return removed
    },
  }
}

/** One module the host has not loaded yet, e.g. `() => import('./plugin')`. */
export type ProviderPluginLoader = () => Promise<unknown>

/** Every plugin this build can load, keyed by the module path the glob reported. */
export type ProviderPluginLoaders = Record<string, ProviderPluginLoader>

export interface PullProviderPluginsResult<TProvider = unknown> extends ProviderPluginInstallResult<TProvider> {
  /** Modules that rejected. The rest still install, so one broken package is not an empty catalogue. */
  failed: Array<{ path: string, error: unknown }>
}

/**
 * Load every plugin, then install the ones that arrived.
 *
 * The modules are pulled in parallel and in a stable order, so two plugins contributing
 * the same id resolve the same way on every run. Nothing is cached here: the caller owns
 * "pulled once", which is what makes the catalogue a thing the app pulled rather than a
 * thing it shipped.
 */
export async function pullProviderPlugins<TProvider>(
  loaders: ProviderPluginLoaders,
  host: ProviderPluginHost<TProvider>,
): Promise<PullProviderPluginsResult<TProvider>> {
  const paths = Object.keys(loaders).sort()
  const modules: Record<string, unknown> = {}
  const failed: PullProviderPluginsResult<TProvider>['failed'] = []

  const settled = await Promise.allSettled(paths.map(path => loaders[path]!()))

  settled.forEach((outcome, index) => {
    const path = paths[index]!
    if (outcome.status === 'fulfilled')
      modules[path] = outcome.value
    else
      failed.push({ path, error: outcome.reason })
  })

  return {
    ...installProviderPlugins(modules, host),
    failed,
  }
}

/**
 * Services are owned: every implementation carries the record that installed it, so a
 * disable can withdraw exactly one contributor's services without touching the others'.
 */
interface ServiceRecord {
  implementation: unknown
  /** Plugin id or plugin address; `app` for non-plugin installers (tests, harnesses). */
  owner: string
}

const services = new Map<ProviderPluginService, ServiceRecord>()

/**
 * Install a service. Called from the host's `addService`; a later call wins and takes
 * ownership of the slot.
 */
export function setProviderPluginService(service: ProviderPluginService, implementation: unknown, owner: string = DEFAULT_SERVICE_OWNER): void {
  services.set(service, { implementation, owner })
}

/** One service implementation, or `undefined` when no plugin offers it. */
export function getProviderPluginService<T>(service: ProviderPluginService): T | undefined {
  return services.get(service)?.implementation as T | undefined
}

/** One service implementation; throws when no plugin offers it. */
export function requireProviderPluginService<T>(service: ProviderPluginService): T {
  const record = services.get(service)
  if (!record) {
    throw new Error(`[provider-plugin] No plugin implements the "${service}" service. Check the app's provider plugins.`)
  }
  return record.implementation as T
}

/**
 * Withdraw every service installed by `owner` — the disposal half of per-record
 * ownership (plugin disable). Slots taken over by a later owner are not touched.
 */
export function withdrawProviderPluginServices(owner: string): void {
  for (const [service, record] of [
    ...services.entries(),
  ]) {
    if (record.owner === owner)
      services.delete(service)
  }
}

/** The owner currently holding a service slot, or `undefined` when none does. */
export function getProviderPluginServiceOwner(service: ProviderPluginService): string | undefined {
  return services.get(service)?.owner
}

/** Drop every service. For tests. */
export function resetProviderPluginServices(): void {
  services.clear()
}
