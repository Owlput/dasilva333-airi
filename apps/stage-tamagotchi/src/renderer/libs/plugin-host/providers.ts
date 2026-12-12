/**
 * The renderer's `providers` SDK hook — the real hand-off (handover plan §6.1): the
 * platform delivers a bundled plugin's module namespace, and this installs it into the
 * app's inference host, attributed to the contributing record's address.
 *
 * It replaces the main-process diagnostic hook retired in P1: interpretation was always
 * the destination SDK's job (§3), and the destination is the renderer — the catalogue,
 * the credential stores, and the engines live there, not in the main process.
 */

import type { ProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'
import type { Logger, ManifestV1, SdkHook } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'
import type { ProviderDefinition } from '@proj-airi/stage-ui/stores/providers/definition'

import { installProviderPlugin, PROVIDER_PLUGIN_API, providerPluginsOf } from '@proj-airi/inference-sdk/provider-plugin'

export function createProvidersSdkHook(host: InferenceHost, log: Logger): SdkHook {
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

    onDisable: (info) => {
      // §6.1 — what a record installed leaves with it: its catalogue entries and its
      // services. Slots another record won stay untouched.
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
