/**
 * The renderer's `providers` SDK hook — the real hand-off (handover plan §6.1): the
 * platform delivers a bundled plugin's module namespace, and this installs it into the
 * app's inference host, attributed to the contributing record's address.
 *
 * It replaces the main-process diagnostic hook retired in P1: interpretation was always
 * the destination SDK's job (§3), and the destination is the renderer — the catalogue,
 * the credential stores, and the engines live there, not in the main process.
 *
 * P3 added the bridge direction (§6.3): a `providers` peer arrives as an established
 * SESSION, never as bytes. The `providers.v1.*` contribution it answers with is
 * catalogue-plane data; the engines we synthesize ARE RPC. Functions never cross.
 */

import type { ProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'
import type { Logger, ManifestV1, SdkHook, SessionView } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'
import type { ProviderDefinition } from '@proj-airi/stage-ui/stores/providers/definition'

import { installProviderPlugin, PROVIDER_PLUGIN_API, providerPluginsOf } from '@proj-airi/inference-sdk/provider-plugin'
import { installBridgeProviders } from '@proj-airi/inference-sdk/provider-plugin-bridge'

/** Below the hook guard: an unanswered `providers.v1.list` fails the hand-off, not the guard. */
const BRIDGE_REQUEST_TIMEOUT_MS = 10_000

export function createProvidersSdkHook(host: InferenceHost, log: Logger): SdkHook {
  // address → live RPC handle, so disable (and re-hand-off) closes exactly one session.
  const bridgeRpcs = new Map<string, { close: () => void }>()

  return {
    // §5.2 — SDK-declared guards around its own work. Installs are synchronous and
    // trivial for first-party plugins; the guard exists for wedged contributions.
    handoffTimeoutMs: 15_000,
    disableTimeoutMs: 5_000,

    onHandoffInProcess: (namespace, info) => {
      const plugins = providerPluginsOf({ [info.address]: namespace as Record<string, unknown> })
      if (plugins.length === 0) {
        throw new TypeError(`"${info.address}" declares the providers SDK but hands off no ProviderPlugin (apiVersion ${PROVIDER_PLUGIN_API})`)
      }

      for (const plugin of plugins as ProviderPlugin<ProviderDefinition>[]) {
        const contributed = installProviderPlugin(plugin, host, info.address)
        if (!contributed) {
          throw new TypeError(`"${info.address}" was authored against provider-plugin api ${plugin.apiVersion}; this app speaks ${PROVIDER_PLUGIN_API}`)
        }
      }

      // §6.4 — a refused duplicate is recorded by the registry and reported here: first
      // contribution wins, the loser keeps its unique ids.
      const refused = host.collisions().filter(entry => entry.rejected === info.address)
      if (refused.length > 0) {
        log.warn('provider catalogue collisions', { address: info.address, ids: refused.map(entry => entry.id) })
      }
    },

    // §6.3 — the bridge direction: the session is the delivery. Fetch the peer's
    // `providers.v1.*` contribution and synthesize remote definitions over it;
    // an unanswered or malformed contribution throws and the record reads Failed
    // for this SDK alone (§5.2) — a bad bridge never touches other records.
    onHandoffBridge: async (session: unknown, info) => {
      // Re-hand-off (reload/re-enable, §8.3): the previous RPC dies first, so the
      // live session converges to exactly one catalogue contribution per address.
      bridgeRpcs.get(info.address)?.close()

      // Placeholder marks this attempt current: if the platform's guard times out
      // or a newer hand-off starts, the late answer must not mutate the catalogue.
      const attempt = { close: () => {} }
      bridgeRpcs.set(info.address, attempt)
      try {
        const installed = await installBridgeProviders({
          // The hook hands the destination an opaque session; this destination
          // speaks the SessionView shape (§6.3) — the cast is the seam.
          session: session as SessionView,
          address: info.address,
          host,
          rpcOptions: { requestTimeoutMs: BRIDGE_REQUEST_TIMEOUT_MS },
          isActive: () => bridgeRpcs.get(info.address) === attempt,
        })
        if (bridgeRpcs.get(info.address) !== attempt) {
          installed.rpc.close()
          return
        }
        bridgeRpcs.set(info.address, installed.rpc)
        log.info('bridge providers installed', { address: info.address, providers: installed.providers.map(entry => entry.id) })

        const refused = host.collisions().filter(entry => entry.rejected === info.address)
        if (refused.length > 0) {
          log.warn('provider catalogue collisions', { address: info.address, ids: refused.map(entry => entry.id) })
        }
      }
      catch (error) {
        if (bridgeRpcs.get(info.address) === attempt) {
          bridgeRpcs.delete(info.address)
        }
        throw error
      }
    },

    onDisable: (info) => {
      // §6.1 — what a record installed leaves with it: its catalogue entries and its
      // services. Slots another record won stay untouched.
      // §7.2 — and a bridge's in-flight RPCs die with the record: pending calls
      // reject observed, they never hang past the session they rode.
      bridgeRpcs.get(info.address)?.close()
      bridgeRpcs.delete(info.address)
      const removed = host.removeProvidersByOwner(info.address)
      log.info('provider contributions withdrawn', { address: info.address, removed })
    },
  }
}

/** The manifest every bundled record carries: grammar-valid (§4.1), addressed by id (§4.5). */
export function bundledManifest(over: Pick<ManifestV1, 'id' | 'name'> & Partial<Pick<ManifestV1, 'description'>>): ManifestV1 {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    version: '1.0.0',
    sdkKeys: ['providers'],
    ...over,
  }
}
