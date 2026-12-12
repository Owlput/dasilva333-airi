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
export interface ProviderPluginHost<TProvider = any> {
  /** Add catalogue entries, deduplicated by id, in the order the plugins are installed. */
  addProviders: (providers: TProvider[]) => void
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
export interface ProviderPlugin<TProvider = any> {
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

export interface ProviderPluginInstallResult<TProvider = any> {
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
    if (plugin.apiVersion !== PROVIDER_PLUGIN_API) {
      skipped.push(plugin)
      continue
    }
    host.addProviders(plugin.providers)
    // The install sees a host whose addService defaults to this plugin as the owner:
    // services a plugin registers are withdrawable with it (per-record ownership).
    plugin.install?.(withServiceOwner(host, plugin.id))
    installed.push(plugin)
  }

  return { installed, skipped }
}

/** The host a plugin's `install` receives: same surface, services tagged with `owner`. */
function withServiceOwner<TProvider>(host: ProviderPluginHost<TProvider>, owner: string): ProviderPluginHost<TProvider> {
  return {
    // `session` is a live getter on the app's host; keep it live, do not snapshot it.
    get session() {
      return host.session
    },
    addProviders: providers => host.addProviders(providers),
    addService: (service, implementation, serviceOwner) => host.addService(service, implementation, serviceOwner ?? owner),
  }
}

/** One module the host has not loaded yet, e.g. `() => import('./plugin')`. */
export type ProviderPluginLoader = () => Promise<unknown>

/** Every plugin this build can load, keyed by the module path the glob reported. */
export type ProviderPluginLoaders = Record<string, ProviderPluginLoader>

export interface PullProviderPluginsResult<TProvider = any> extends ProviderPluginInstallResult<TProvider> {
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

  return { ...installProviderPlugins(modules, host), failed }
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

const DEFAULT_SERVICE_OWNER = 'app'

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
  for (const [service, record] of [...services.entries()]) {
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
