/**
 * The web plugin platform (handover plan §9 P5, bundle seam per §6.2.3).
 *
 * One platform, one destination: the user plugin tree over `/api/plugins` and
 * the first-party driver plugins over the generated `/runtime-drivers/index.json`
 * use the same `{ slug, manifest }` listing and URL artifact loader. The
 * first-party provider packages remain BUNDLED RECORDS — the web mirror of
 * desktop's `RENDERER_PLUGIN_RECORDS` (P1). Both hand `providers` into the same
 * inference host, so a disk plugin and a first-party plugin are indistinguishable
 * at the destination (§6.1, §11: hosts are transport, not policy). The former
 * build-time glob is deleted: provider definitions now
 * arrive through toggleable records, and a disabled record actually removes
 * its providers from the catalogue (the disposal seam in stage-ui's
 * `plugin-host.ts`). Boot still carries no provider modules: discovery is
 * manifests-only (§5.2), module bytes pull when a surface first asks.
 *
 * Enablement is canonical HERE (unlike the desktop, D1): there is no second
 * process on web, so this platform's policy store is localStorage itself
 * (§7.1; §13 D2 gives the desktop renderer its copy from main — web is main).
 * A consequence the desktop never had to face: bundled records are therefore
 * user-disableable on web. That is accepted product behavior, not drift — the
 * surfaces already render what is missing (`useProviderAvailability`).
 */

import type { Logger, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { DriversSdkHookHandle } from '@proj-airi/stage-renderer-sdk/host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createPluginsApiSource, createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { resolveRuntimeDriverModuleSpecifier } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { registerProviderCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/catalogue'
import { registerEngineCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/engines'
import { planDriverBoot } from '@proj-airi/stage-ui/libs/model-drivers/startup-driver'

import { createRuntimeDriverPluginSource } from './model-drivers/runtime-driver-plugins'
import { ensureRecords, WEB_BUNDLED_RECORDS } from './plugin-bundled-records'

/**
 * Persisted-key inventory: docs/data-catalog.md.
 *
 * One platform, both hooks (redesign v27): the web mirror of desktop's architecture, where main's platform
 * carries `providers` AND `model-drivers` — on web this process IS main (D1), so the same policy store is
 * the enablement truth for driver records too. A user disabling a driver here removes it from the host's
 * table on the next boot, exactly like a provider.
 */
const POLICY_STORAGE_KEY = 'airi:plugins:v1'

function createConsoleLogger(): Logger {
  const line = (message: string, fields?: Record<string, unknown>) => fields
    ? `${message} ${JSON.stringify(fields)}`
    : message
  return {
    // no-console bans console.debug; platform debug chatter is not worth a shim.
    debug: () => {},
    info: (message, fields) => console.info(`[plugins] ${line(message, fields)}`),
    warn: (message, fields) => console.warn(`[plugins] ${line(message, fields)}`),
    error: (message, fields) => console.error(`[plugins] ${line(message, fields)}`),
  }
}

export interface ServedPluginLane {
  platform: PluginPlatform
  log: Logger
  /**
   * The driver-host seam (redesign v27): the live `model-drivers` hook this platform registered.
   * `libs/model-drivers/host.ts` is its only consumer: it composes the boot host from `tableEntries()`, binds to
   * the registry, and reconciles flags after start.
   */
  drivers: DriversSdkHookHandle
  /** Driver records the awaited startup pass could not land. */
  failedDrivers: string[]
  /** Load the remaining driver records once the stage host is running; idempotent. */
  loadDeferredDrivers: () => Promise<void>
  /**
   * Provenance for the inspector bridge (rosetta §16): the listing origin in
   * place of a disk root (web has no folder to show), and the `known` set
   * measured BEFORE this boot's discovery — first-sight (§7.1) must not be
   * stamped away by the very scan that finds the plugins.
   */
  inspector: { root: string, knownAtBoot: ReadonlySet<string> }
}

export interface StartServedPluginHostOptions {
  log?: Logger
  /** The active card's binding driver id; only its matching record is awaited before the host starts. */
  startupDriverId?: string
}

/**
 * Boot the platform: add the bundled + served sources, register the
 * destination hook, flip the stage-ui catalogue seams to acquisition-backed,
 * discover (absent or failing server = an empty served tree, never a boot
 * error — the fetch source keeps its last snapshot), and restore enablement
 * from localStorage. The returned platform is the control surface
 * (`enable`/`disable` persist to the store; §7.1); nothing loads until a
 * record is enabled (§5.2) — bundled records ride the category default.
 */
export async function startServedPluginHost(inferenceHost: InferenceHost, options: StartServedPluginHostOptions = {}): Promise<ServedPluginLane> {
  const log = options.log ?? createConsoleLogger()
  const origin = window.location.origin
  const platform = createPlatform({
    store: createStoragePolicyStore(window.localStorage, POLICY_STORAGE_KEY),
    log,
    // §5.2 byte-timeout law for served bytes: a stalled host fails the load, not the page.
    byteTimeoutMs: 30_000,
  })

  const listUrl = `${origin}/api/plugins`
  platform.addSource(createBundledSource('bundled', WEB_BUNDLED_RECORDS))
  // First-party drivers ship as static served plugins: discovery, policy and URL byte loading
  // use the same source implementation as the user plugin tree.
  const driverPlugins = createRuntimeDriverPluginSource()
  platform.addSource(driverPlugins)
  await platform.registerSdkHook('providers', createProvidersSdkHook(inferenceHost, log))
  const drivers = createDriversSdkHook(log, {
    resolveEntrypointSpecifier: ({ driverId, specifier }) => {
      const record = platform.view().find(entry => entry.address === driverId)
      return record?.entryUrl ? resolveRuntimeDriverModuleSpecifier(record.entryUrl, specifier) : undefined
    },
  })
  await platform.registerSdkHook('model-drivers', drivers.hook)
  platform.addSource(createPluginsApiSource({ listUrl }))

  // The stage-ui seams keep their timing contract; the install route is the
  // platform's. SDK keys + manifests are the selection: a served provider the
  // user enabled is loaded by the same rule as a bundled one.
  registerProviderCatalogueAcquisition({
    ensure: async () => ({ failed: await platform.ensureSdk('providers') }),
  })
  registerEngineCatalogueAcquisition({
    ensure: async () => ({ failed: await platform.ensureSdk('providers') }),
  })

  // `hydrate()` caches, so the start pass below re-uses this read; the capture
  // only has to precede discovery.
  const knownAtBoot = new Set((await platform.policy.hydrate()).known)

  const boot = await platform.start()
  if (boot.loadedAtBoot.length > 0) {
    log.info('served plugins loaded at boot', { addresses: boot.loadedAtBoot })
  }
  // Pull the active card's driver to hand-off (§7.1) before the host starts. The rest wait for the background
  // pass, so a slow unrelated driver bundle cannot hold the first frame; sequential order is retained in each pass.
  const bootPlan = planDriverBoot(platform.sdkAddresses('model-drivers'), options.startupDriverId)
  const failedDrivers = await ensureRecords(platform, bootPlan.startup)
  if (failedDrivers.length > 0)
    log.warn('driver records did not land', { addresses: failedDrivers })

  let deferredLoad: Promise<void> | undefined
  function loadDeferredDrivers(): Promise<void> {
    deferredLoad ??= (async () => {
      if (bootPlan.deferred.length === 0)
        return
      try {
        const failed = await ensureRecords(platform, bootPlan.deferred)
        if (failed.length > 0)
          log.warn('deferred driver records did not land', { addresses: failed })
      }
      catch (error) {
        log.warn('deferred driver load failed', { error: String(error) })
      }
    })()
    return deferredLoad
  }

  return {
    platform,
    log,
    drivers,
    failedDrivers,
    loadDeferredDrivers,
    inspector: { root: listUrl, knownAtBoot },
  }
}
