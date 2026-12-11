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
 * The app collects every plugin and installs them into one host:
 *
 *   installProviderPlugins(import.meta.glob('.../provider-*\/src/plugin.ts', { eager: true }), createInferenceHost())
 *
 * `install` is synchronous and runs during boot, before the first catalogue read.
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
  /** Register a service implementation; `readProviderPluginService` reads it back. */
  addService: (service: ProviderPluginService, implementation: unknown) => void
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
    plugin.install?.(host)
    installed.push(plugin)
  }

  return { installed, skipped }
}

const services = new Map<ProviderPluginService, unknown>()

/** Install a service. Called from the host's `addService`; a later call wins. */
export function setProviderPluginService(service: ProviderPluginService, implementation: unknown): void {
  services.set(service, implementation)
}

/** One service implementation, or `undefined` when no plugin offers it. */
export function getProviderPluginService<T>(service: ProviderPluginService): T | undefined {
  return services.get(service) as T | undefined
}

/** One service implementation; throws when no plugin offers it. */
export function requireProviderPluginService<T>(service: ProviderPluginService): T {
  const implementation = services.get(service)
  if (!implementation) {
    throw new Error(`[provider-plugin] No plugin implements the "${service}" service. Check the app's provider plugins.`)
  }
  return implementation as T
}

/** Drop every service. For tests. */
export function resetProviderPluginServices(): void {
  services.clear()
}
