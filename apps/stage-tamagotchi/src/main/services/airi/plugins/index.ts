import type { Logger, PluginPlatform, PluginSource, PolicyState, PolicyStore, SdkHook } from '@proj-airi/plugin-sdk/plugin-host'
import type { ManifestV1 } from '@proj-airi/plugin-sdk/types'

import type {
  PluginHostDebugSnapshot,
  PluginHostTransitionSummary,
  PluginRecordSummary,
  PluginRegistrySnapshot,
} from '../../../../shared/eventa'
import type { HubServerChannelLike } from './bridge'

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createFilePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/node'
import { app, ipcMain } from 'electron'

import {
  electronPluginInspect,
  electronPluginList,
  electronPluginLoad,
  electronPluginLoadEnabled,
  electronPluginRelayChangedEvent,
  electronPluginRelayList,
  electronPluginReload,
  electronPluginSetEnabled,
} from '../../../../shared/eventa'
import { createHubBridge } from './bridge'
import { mainUserPluginSource } from './bundled'
import { relayRoots, toRelayEntries } from './relay'
import { attachPluginSchemeHandler } from './scheme'

/**
 * The Electron plugin host (docs/design-plugin-architecture.md). The app is
 * the RUNTIME supplier (§5.5): it points the core at the user plugin folder
 * and the persisted policy file, registers its SDK hooks, and exposes the
 * devtools seam over IPC. The core stores and routes; nothing here is
 * re-interpreted by it (§3).
 *
 * Layout:
 * - plugins: %USER_DATA%/plugins/v1/<folder>/airi_plugin_manifest.json (§8.1;
 *   a folder whose manifest is missing or unreadable is listed invalid, never
 *   dropped — §4.2)
 * - policy:  %USER_DATA%/plugins-v1.json, address-keyed
 *            { enabled, disabled, boot, known } (§7.1, §4.5)
 */

export interface PluginHostService {
  platform: ReturnType<typeof createPlatform>
  manifests: ManifestV1[]
  bridge: ReturnType<typeof createHubBridge>
  notifyRelayChanged: () => void
}

/**
 * §7.1 — persisted entries never vanish silently; this store only ADDS
 * information. The one documented rewrite is the migration off the retired
 * name-keyed shape: old manifests carried no `id`, so their address IS the
 * manifest path (§4.5) and names resolve through the old `known` map.
 */
function migrateLegacyPolicy(raw: Record<string, unknown>): Partial<PolicyState> {
  const knownMap = (typeof raw.known === 'object' && raw.known !== null
    ? raw.known
    : {}) as Record<string, { path?: string }>
  const legacyEnabled = Array.isArray(raw.enabled)
    ? raw.enabled.filter((entry): entry is string => typeof entry === 'string')
    : []
  const resolve = (name: string) => knownMap[name]?.path ?? name
  return {
    enabled: [
      ...new Set(legacyEnabled.map(resolve)),
    ],
    disabled: [],
    boot: [],
    known: [
      ...new Set([
        ...Object.keys(knownMap).map(name => knownMap[name]?.path ?? name),
        ...legacyEnabled.map(resolve),
      ]),
    ],
  }
}

function createMigratedPolicyStore(path: string): PolicyStore {
  const base = createFilePolicyStore(path)
  return {
    async load() {
      const raw = await base.load()
      if (!raw) {
        return null
      }
      const looksNew = Array.isArray((raw as Partial<PolicyState>).known) && Array.isArray((raw as Partial<PolicyState>).enabled)
      if (looksNew) {
        return raw
      }
      const migrated = migrateLegacyPolicy(raw as Record<string, unknown>)
      // Rewrite the file once, immediately: keeping the legacy shape on disk
      // would re-migrate every boot (and hide the true persisted state from
      // the devtools inspector). Decisions are preserved, never dropped.
      await base.save(migrated as PolicyState)
      return migrated
    },
    save: state => base.save(state),
  }
}

function createLogger(): Logger {
  const logg = useLogg('main/plugin-host').useGlobalConfig()
  return {
    debug: (message, fields) => logg.withFields(fields ?? {}).debug(message),
    info: (message, fields) => logg.withFields(fields ?? {}).log(message),
    warn: (message, fields) => logg.withFields(fields ?? {}).warn(message),
    error: (message, fields) => logg.withFields(fields ?? {}).error(message),
  }
}

/** Create the process's one plugin platform; it may be built before app-ready, then started later. */
export function createMainPluginPlatform(params: { pluginsRoot: string, sources: readonly PluginSource[] }): PluginPlatform {
  const platform = createPlatform({
    store: createMigratedPolicyStore(join(app.getPath('userData'), 'plugins-v1.json')),
    log: createLogger(),
    byteTimeoutMs: 30_000,
  })
  for (const source of params.sources)
    platform.addSource(source)
  return platform
}

export interface SetupPluginHostParams {
  serverChannel: HubServerChannelLike
  /** §5.1/§7 — sources beyond the disk folder (the app's bundled plugin records). */
  sources?: readonly PluginSource[]
  /** §7 — the destination hooks this app instance installs, keyed by sdkKey. */
  sdkHooks?: readonly { key: string, hook: SdkHook }[]
  /** Plugin locale trees keyed by the canonical plugin address. */
  relayLocales?: () => Record<string, Record<string, unknown>>
  /** Shared with the multimodal main host so both scan the same user tree. */
  userDirectorySource?: PluginSource
  /** A platform built early (for pre-ready plugins) and reused here, not a second instance. */
  platform?: PluginPlatform
  /** Preserve first-sight state across the early discovery pass. */
  knownAtBoot?: ReadonlySet<string>
}

export async function setupPluginHost(params: SetupPluginHostParams): Promise<PluginHostService> {
  const log = useLogg('main/plugin-host').useGlobalConfig()
  const pluginsRoot = join(app.getPath('userData'), 'plugins', 'v1')
  await mkdir(pluginsRoot, { recursive: true })

  const platform = params.platform ?? createMainPluginPlatform({
    pluginsRoot,
    sources: [
      params.userDirectorySource ?? mainUserPluginSource(pluginsRoot),
      ...(params.sources ?? []),
    ],
  })
  // Before `start()`, always: boot-enabled records hand off during the boot pass
  // (§5.4), so a hook registered afterwards would miss its first contributions.
  for (const { key, hook } of params.sdkHooks ?? [])
    platform.registerSdkHook(key, hook)

  // §5.5 transport: `airi-plugin://` answers ONLY inside roots this instance has
  // discovered; the renderer's relay imports entry bytes through it.
  attachPluginSchemeHandler(() => relayRoots(platform))

  // §9 — out-of-process plugins ride the 6121 hub: announcements record,
  // hand-off follows enablement, and the platform's delivery verdict is
  // enforced on the relay path (§7.2). The hub keeps owning tokens; this seam
  // only translates and observes (§9.1).
  const bridge = createHubBridge(platform, params.serverChannel)

  const { context } = createContext(ipcMain)

  // The `providers` hook belongs to the renderer: producer catalogue,
  // credentials, and engines live there. A disk plugin declaring `providers`
  // records an Unfulfilled SDK status until the P2 relay hands its namespace
  // to the renderer.

  log.withFields({ pluginsRoot }).log('starting plugin host')
  // `isNew` (§7.1 first-sight badge) must be measured BEFORE this run's
  // discovery stamps the seen set.
  const knownAtBoot = params.knownAtBoot ?? new Set((await platform.policy.hydrate()).known)
  const boot = await platform.start() // hydrate → discover → boot (§5.4)
  log.withFields({ loadedAtBoot: boot.loadedAtBoot.length }).log('plugin host started')

  // §7.2 — disappearance sweep at startup so removed folders terminal-fault
  // before anything asks the registry.
  const removed = await platform.checkSources()
  if (removed.length > 0) {
    log.withFields({ removed }).warn('plugin sources disappeared; entries discarded')
  }

  function toRegistrySnapshot(): PluginRegistrySnapshot {
    const policy = platform.policy.snapshot()
    const plugins: PluginRecordSummary[] = platform.view().map(record => ({
      recordKey: record.recordKey,
      address: record.address,
      name: record.name,
      category: record.category,
      state: record.state,
      faultKind: record.faultKind,
      validation: record.validation,
      sdkStatuses: record.sdkStatuses,
      path: record.path,
      version: (record.manifest as ManifestV1 | null)?.version ?? null,
      sdkKeys: (record.manifest as { sdkKeys?: string[] } | null)?.sdkKeys ?? [],
      isNew: !knownAtBoot.has(record.address),
      boot: policy.boot.includes(record.address),
    }))
    return { root: pluginsRoot, plugins }
  }

  function toDebugSnapshot(): PluginHostDebugSnapshot {
    const transitions: PluginHostTransitionSummary[] = platform.transitions()
      .filter(event => event.type === 'transition')
      .slice(-50)
      .map(event => ({
        address: event.address,
        from: event.from,
        to: event.to,
        reason: event.reason,
        faultKind: event.faultKind,
        at: event.at,
      }))
    return {
      registry: toRegistrySnapshot(),
      sessions: platform.sessions().map(session => ({
        sessionId: session.sessionId,
        address: session.address,
        name: session.name,
        category: session.category,
        runtime: session.runtime,
        phase: session.phase,
        sdkStatuses: session.sdkStatuses,
      })),
      transitions,
      policy: platform.policy.snapshot(),
      refreshedAt: Date.now(),
    }
  }

  const pushRelay = () => context.emit(electronPluginRelayChangedEvent, undefined)

  defineInvokeHandler(context, electronPluginList, async () => {
    // §5.3 — listing IS a re-requestable scan: new folders appear without a
    // restart, collisions re-quarantine, fixed records clear.
    await platform.discover()
    pushRelay()
    return toRegistrySnapshot()
  })

  // The relay feed (§6.2 D1/D2): a pure projection of canonical state — scanning is
  // the list/inspect handlers' job; the renderer re-pulls whenever anything changed.
  defineInvokeHandler(context, electronPluginRelayList, async () => {
    return toRelayEntries(platform, undefined, params.relayLocales?.())
  })

  defineInvokeHandler(context, electronPluginSetEnabled, async (payload) => {
    // §7.1 enablement by ADDRESS; §4.5 collided/invalid addresses throw and
    // the renderer surfaces the reason.
    if (payload.enabled) {
      await platform.enable(payload.address)
      // This explicit settings action also loads records for the hooks this
      // process owns. Provider-only plugins stay for the renderer mirror.
      await platform.ensureHookedPlugins()
    }
    else {
      await platform.disable(payload.address)
    }

    pushRelay()
    return toRegistrySnapshot()
  })

  defineInvokeHandler(context, electronPluginLoad, async (payload) => {
    // Policy-gated load (§7.1): disabled throws; invalid never loads (§4.2).
    await platform.load(payload.address)
    return toRegistrySnapshot()
  })

  defineInvokeHandler(context, electronPluginLoadEnabled, async () => {
    // Explicit bulk ask (§5.4): every enabled in-process record is loaded.
    // A failure faults that record alone (§7.5) and the sweep continues.
    for (const record of platform.view()) {
      if (record.category === 'bridge' || record.state === 'invalid') {
        continue
      }
      if (record.state === 'enabled' || record.state === 'faulted') {
        await platform.load(record.address).catch(() => {})
      }
    }
    return toRegistrySnapshot()
  })

  defineInvokeHandler(context, electronPluginReload, async (payload) => {
    // §8.3 — the platform re-runs its half only. Default hot; reimport busts
    // the module cache. Never touches enablement.
    await platform.reload(payload.address, { reimport: payload.reimport ?? false })
    return toRegistrySnapshot()
  })

  defineInvokeHandler(context, electronPluginInspect, async () => {
    await platform.discover()
    pushRelay()
    return toDebugSnapshot()
  })

  // Late-boot race (the renderer may have come up before these handlers existed):
  // one push after the host is fully wired wakes any mirror that is already listening.
  pushRelay()

  const manifests = platform.view()
    .map(record => record.manifest as ManifestV1 | null)
    .filter((manifest): manifest is ManifestV1 => manifest !== null)

  return { platform, manifests, bridge, notifyRelayChanged: pushRelay }
}
