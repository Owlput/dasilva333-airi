/**
 * The host a provider plugin installs into: the catalogue the UI reads, the services a
 * plugin implements, and the app state a vendor may ask about.
 *
 * - caller: the app entry, once, before the first catalogue read. The entry only
 *   registers the host with a lazy glob; the pull happens when a surface asks for it
 *     `registerProviderCatalogueLoaders(import.meta.glob('.../provider-*\/src/plugin.ts'), createInferenceHost())`
 * - the catalogue stops being a list the app passes in: plugins push into it
 */

import type { ProviderPluginHost } from '@proj-airi/inference-sdk/provider-plugin'

import type { ProviderDefinition } from '../../stores/providers/definition'

import { setProviderPluginService } from '@proj-airi/inference-sdk/provider-plugin'

import { bumpProviderCatalogueVersion, setProviderDefinitionSource } from '../../stores/providers/catalog'
import { getProviderRuntimeHooks } from '../providers/runtime'

/**
 * Build the host for this app. Registers the definition source immediately; providers
 * arrive as plugins are installed.
 */
export function createInferenceHost(): ProviderPluginHost<ProviderDefinition> {
  const providers: ProviderDefinition[] = []
  const installed = new Set<string>()

  setProviderDefinitionSource(() => providers)

  return {
    get session() {
      return getProviderRuntimeHooks()
    },

    // First registration wins: both provider packages read one table today, so the same
    // definition can arrive twice.
    addProviders(next) {
      let added = 0
      for (const definition of next) {
        if (installed.has(definition.id))
          continue
        installed.add(definition.id)
        providers.push(definition)
        added++
      }
      // A plugin pulled after boot grows the catalogue a mounted surface may be showing.
      if (added > 0)
        bumpProviderCatalogueVersion()
    },

    addService(service, implementation, owner) {
      setProviderPluginService(service, implementation, owner)
    },
  }
}
