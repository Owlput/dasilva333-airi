/**
 * The web half of the plugin inspector bridge (rosetta §16).
 *
 * The shared plugin surfaces — `/settings/modules/plugins` and
 * `/devtools/plugin-host` — read ONE store (`usePluginHostInspectorStore`).
 * Desktop feeds that store over IPC (renderer `App.vue` → main's invoke
 * table); web has no second process, so the in-process served platform is
 * wired DIRECTLY. This module is the same projection main serializes
 * (`apps/stage-tamagotchi/src/main/services/airi/plugins/index.ts`): same
 * snapshot shapes, same §5.6 state vocabulary, no UI-specific fork.
 */
import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { PluginHostDebugSnapshot, PluginRegistrySnapshot } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'
import type { Pinia } from 'pinia'

import { usePluginHostInspectorStore } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'

// The devtools rail shows the tail; the transport never buffers more history
// than the registry already keeps (§8.3).
const TRANSITION_WINDOW = 50

interface BridgeContext {
  platform: PluginPlatform
  root: string
  knownAtBoot: ReadonlySet<string>
}

function toRegistrySnapshot({ platform, root, knownAtBoot }: BridgeContext): PluginRegistrySnapshot {
  const policy = platform.policy.snapshot()
  return {
    root,
    plugins: platform.view().map(record => ({
      recordKey: record.recordKey,
      address: record.address,
      name: record.name,
      category: record.category,
      state: record.state,
      faultKind: record.faultKind,
      validation: record.validation,
      sdkStatuses: record.sdkStatuses,
      path: record.path,
      version: (record.manifest as { version?: string } | null)?.version ?? null,
      sdkKeys: (record.manifest as { sdkKeys?: string[] } | null)?.sdkKeys ?? [],
      isNew: !knownAtBoot.has(record.address),
      boot: policy.boot.includes(record.address),
    })),
  }
}

function toDebugSnapshot(ctx: BridgeContext): PluginHostDebugSnapshot {
  const { platform } = ctx
  return {
    registry: toRegistrySnapshot(ctx),
    sessions: platform.sessions().map(session => ({ ...session })),
    transitions: platform.transitions()
      .filter(event => event.type === 'transition')
      .slice(-TRANSITION_WINDOW)
      .map(event => ({
        address: event.address,
        from: event.from,
        to: event.to,
        reason: event.reason,
        faultKind: event.faultKind,
        at: event.at,
      })),
    policy: platform.policy.snapshot(),
    refreshedAt: Date.now(),
  }
}

export function attachPluginInspectorBridge(
  platform: PluginPlatform,
  inspector: { root: string, knownAtBoot: ReadonlySet<string> },
  pinia?: Pinia,
): void {
  const ctx: BridgeContext = { platform, root: inspector.root, knownAtBoot: inspector.knownAtBoot }
  const store = usePluginHostInspectorStore(pinia)

  store.setBridge({
    async list() {
      // §5.3 — listing IS a re-requestable scan; a served listing has no
      // disappearance probe, the refetch judges membership instead (§7.2).
      await platform.discover()
      return toRegistrySnapshot(ctx)
    },

    async setEnabled(payload) {
      // §7.1 enablement by address; collided/invalid addresses throw and the
      // store surfaces the reason (§4.5) exactly as the desktop lane does.
      if (payload.enabled) {
        await platform.enable(payload.address)
        // Enabling is permission; this explicit UI action also asks the host to
        // load it for every SDK hook this window owns (runtime plugins included).
        await platform.ensureHookedPlugins()
      }
      else {
        await platform.disable(payload.address)
      }
      return toRegistrySnapshot(ctx)
    },

    async loadEnabled() {
      // Explicit bulk ask (§5.4): every enabled in-process record loads; a
      // failure faults that record alone (§7.5) and the sweep continues.
      for (const record of platform.view()) {
        if (record.category === 'bridge' || record.state === 'invalid')
          continue
        if (record.state === 'enabled' || record.state === 'faulted')
          await platform.load(record.address).catch(() => {})
      }
      return toRegistrySnapshot(ctx)
    },

    async load(payload) {
      await platform.load(payload.address)
      return toRegistrySnapshot(ctx)
    },

    async reload(payload) {
      // §8.3 — the platform re-runs its half only; default hot, reimport
      // busts the module map. Never touches enablement.
      await platform.reload(payload.address, { reimport: payload.reimport ?? false })
      return toRegistrySnapshot(ctx)
    },

    async inspect() {
      await platform.discover()
      return toDebugSnapshot(ctx)
    },
  })
}
