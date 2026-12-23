/**
 * The `providers` SDK hook — the destination's interpretation of a hand-off
 * (handover plan §6.1/§6.3), written once at the destination so every host
 * (tamagotchi's renderer platform, stage-web's served platform) registers the
 * same policy instead of re-authoring it (§11: hosts are transport, not policy).
 *
 * The return value is structurally an `SdkHook` of the plugin platform; this
 * module deliberately imports nothing from it — the hook contract is four
 * members, the platform's own call sites type-check the shape.
 *
 * In-process direction (§6.1): the namespace is a module record; installs are
 * owned by the handing-off record's address, foreign `apiVersion` throws.
 * Bridge direction (§6.3): the session is the delivery; the peer's
 * `providers.v1.*` contribution is catalogue-plane data and the engines
 * synthesized over it ARE RPC — functions never cross.
 */

import type { ProviderPlugin, ProviderPluginHost } from './provider-plugin'
import type { BridgeSessionLike } from './provider-plugin-bridge'

import { installProviderPlugin, PROVIDER_PLUGIN_API, providerPluginsOf } from './provider-plugin'
import { installBridgeProviders } from './provider-plugin-bridge'

/** The InferenceHost seam minus `session`: what the hook may withdraw and inspect. */
export interface ProvidersHookHost<TProvider extends { id: string }> extends ProviderPluginHost<TProvider> {
  removeProvidersByOwner: (owner: string) => number
  collisions: () => Array<{ id: string, kept: string, rejected: string }>
}

/** Structural `Logger` of the platform; the app's console adapter satisfies it. */
export interface ProvidersHookLog {
  debug?: (message: string, fields?: Record<string, unknown>) => void
  info: (message: string, fields?: Record<string, unknown>) => void
  warn: (message: string, fields?: Record<string, unknown>) => void
  error?: (message: string, fields?: Record<string, unknown>) => void
}

/** Structural `HandoffInfo`/`DisableInfo`: the hook only ever needs the address. */
export interface ProvidersHookRecord {
  address: string
}

export interface ProvidersSdkHook {
  handoffTimeoutMs: number
  disableTimeoutMs: number
  onHandoffInProcess: (namespace: unknown, info: ProvidersHookRecord) => void
  onHandoffBridge: (session: unknown, info: ProvidersHookRecord) => Promise<void>
  onDisable: (info: ProvidersHookRecord) => void
}

export interface CreateProvidersSdkHookOptions {
  /** Below the hook guard: an unanswered `providers.v1.list` fails the hand-off, not the guard. */
  bridgeRequestTimeoutMs?: number
  handoffTimeoutMs?: number
  disableTimeoutMs?: number
}

export function createProvidersSdkHook<TProvider extends { id: string }>(
  host: ProvidersHookHost<TProvider>,
  log: ProvidersHookLog,
  options: CreateProvidersSdkHookOptions = {},
): ProvidersSdkHook {
  const bridgeRequestTimeoutMs = options.bridgeRequestTimeoutMs ?? 10_000

  // address → live RPC handle, so disable (and re-hand-off) closes exactly one session.
  const bridgeRpcs = new Map<string, { close: () => void }>()

  const warnCollisions = (address: string) => {
    // §6.4 — a refused duplicate is recorded by the registry and reported here: first
    // contribution wins, the loser keeps its unique ids.
    const refused = host.collisions().filter(entry => entry.rejected === address)
    if (refused.length > 0) {
      log.warn('provider catalogue collisions', {
        address,
        ids: refused.map(entry => entry.id),
      })
    }
  }

  return {
    // §5.2 — SDK-declared guards around its own work. Installs are synchronous and
    // trivial for first-party plugins; the guard exists for wedged contributions.
    handoffTimeoutMs: options.handoffTimeoutMs ?? 15_000,
    disableTimeoutMs: options.disableTimeoutMs ?? 5_000,

    onHandoffInProcess: (namespace, info) => {
      const plugins = providerPluginsOf({ [info.address]: namespace as Record<string, unknown> })
      if (plugins.length === 0) {
        throw new TypeError(`"${info.address}" declares the providers SDK but hands off no ProviderPlugin (apiVersion ${PROVIDER_PLUGIN_API})`)
      }

      for (const plugin of plugins as ProviderPlugin<TProvider>[]) {
        const contributed = installProviderPlugin(plugin, host, info.address)
        if (!contributed) {
          throw new TypeError(`"${info.address}" was authored against provider-plugin api ${plugin.apiVersion}; this app speaks ${PROVIDER_PLUGIN_API}`)
        }
      }

      warnCollisions(info.address)
    },

    onHandoffBridge: async (session, info) => {
      // Re-hand-off (reload/re-enable, §8.3): the previous RPC dies first, so the
      // live session converges to exactly one catalogue contribution per address.
      bridgeRpcs.get(info.address)?.close()

      // Placeholder marks this attempt current: if the platform's guard times out
      // or a newer hand-off starts, the late answer must not mutate the catalogue.
      const attempt = {
        close: () => {},
      }
      bridgeRpcs.set(info.address, attempt)
      try {
        const installed = await installBridgeProviders({
          // The platform hands the destination an opaque session; this destination
          // speaks the bridge's structural view (§6.3) — the cast is the seam.
          session: session as BridgeSessionLike,
          address: info.address,
          host,
          rpcOptions: { requestTimeoutMs: bridgeRequestTimeoutMs },
          isActive: () => bridgeRpcs.get(info.address) === attempt,
        })
        if (bridgeRpcs.get(info.address) !== attempt) {
          installed.rpc.close()
          return
        }
        bridgeRpcs.set(info.address, installed.rpc)
        log.info('bridge providers installed', {
          address: info.address,
          providers: installed.providers.map(entry => entry.id),
        })
        warnCollisions(info.address)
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
