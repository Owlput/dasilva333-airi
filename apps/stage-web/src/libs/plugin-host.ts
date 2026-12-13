/**
 * The served-lane plugin platform for the web stage (handover plan §9 P5).
 *
 * `apps/server` publishes the disk plugin tree over `/api/plugins` (P5 server
 * half): a listing of `{ slug, manifest }` and artifact bytes per plugin. This
 * module turns that endpoint into an ordinary platform source — no bespoke
 * loading path — and routes `providers` hand-offs into the same inference host
 * the bundled glob loaders feed, so a disk plugin and a first-party plugin are
 * indistinguishable at the destination (§6.1, §11: hosts are transport, not policy).
 *
 * Enablement is canonical HERE (unlike the desktop, D1): there is no second
 * process on web, so this platform's policy store is localStorage itself
 * (§7.1; §13 D2 gives the desktop renderer its copy from main — web is main).
 */

import type { Logger, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createPluginsApiSource, createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'

/** Persisted-key inventory: docs/data-catalog.md. */
const POLICY_STORAGE_KEY = 'airi:plugins:v1'

function createConsoleLogger(): Logger {
  const line = (message: string, fields?: Record<string, unknown>) => fields ? `${message} ${JSON.stringify(fields)}` : message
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
}

/**
 * Boot the served lane: discover `/api/plugins` (absent or failing server = an
 * empty tree, never a boot error — the fetch source keeps its last snapshot),
 * register the destination hook, restore enablement from localStorage. The
 * returned platform is the control surface (`enable`/`disable` persist to the
 * store; §7.1); nothing loads until a record is enabled (§5.2).
 */
export async function startServedPluginHost(inferenceHost: InferenceHost, log: Logger = createConsoleLogger()): Promise<ServedPluginLane> {
  const origin = window.location.origin
  const platform = createPlatform({
    store: createStoragePolicyStore(window.localStorage, POLICY_STORAGE_KEY),
    log,
    // §5.2 byte-timeout law for served bytes: a stalled host fails the load, not the page.
    byteTimeoutMs: 30_000,
  })

  await platform.registerSdkHook('providers', createProvidersSdkHook(inferenceHost, log))
  platform.addSource(createPluginsApiSource({ listUrl: `${origin}/api/plugins` }))

  const boot = await platform.start()
  if (boot.loadedAtBoot.length > 0) {
    log.info('served plugins loaded at boot', { addresses: boot.loadedAtBoot })
  }
  return { platform, log }
}
