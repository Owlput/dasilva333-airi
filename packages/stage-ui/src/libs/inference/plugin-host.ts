/**
 * The host a provider plugin installs into: the catalogue the UI reads, the services a
 * plugin implements, and the app state a vendor may ask about.
 *
 * - caller: the app entry, once, before the first catalogue read. The entry only
 *   registers the host with a lazy glob; the pull happens when a surface asks for it
 *     `registerProviderCatalogueLoaders(import.meta.glob('.../provider-*\/src/plugin.ts'), createInferenceHost())`
 * - the catalogue stops being a list the app passes in: plugins push into it
 */

import type { ProviderPluginHost, ProviderPluginRegistry } from '@proj-airi/inference-sdk/provider-plugin'

import type { ProviderDefinition } from '../../stores/providers/definition'

import { createProviderPluginRegistry } from '@proj-airi/inference-sdk/provider-plugin'

import { bumpProviderCatalogueVersion, setProviderDefinitionSource } from '../../stores/providers/catalog'
import { getProviderRuntimeHooks } from '../providers/runtime'

/**
 * The host plus the disposal seam: what a contributing record owns (catalogue ids,
 * services) can be withdrawn when the plugin platform disables it.
 */
export interface InferenceHost extends ProviderPluginHost<ProviderDefinition> {
  removeProvidersByOwner: ProviderPluginRegistry<ProviderDefinition>['removeByOwner']
  ownerOf: ProviderPluginRegistry<ProviderDefinition>['ownerOf']
  collisions: ProviderPluginRegistry<ProviderDefinition>['collisions']
}

/**
 * Build the host for this app. Registers the definition source immediately; providers
 * arrive as plugins are installed.
 */
export function createInferenceHost(): InferenceHost {
  const registry = createProviderPluginRegistry<ProviderDefinition>({
    session: () => getProviderRuntimeHooks(),
    // A plugin pulled after boot grows the catalogue a mounted surface may be showing.
    onCatalogueChange: bumpProviderCatalogueVersion,
  })

  setProviderDefinitionSource(registry.providers)

  return Object.assign(registry.host, {
    removeProvidersByOwner: registry.removeByOwner,
    ownerOf: registry.ownerOf,
    collisions: registry.collisions,
  })
}
