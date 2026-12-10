import { listProviderDefinitions } from './providers/catalog'
import { isStageTamagotchi } from '@proj-airi/stage-shared'

export interface PluginHostProviderSummary {
  name: string
}

export function listProvidersForPluginHost(): PluginHostProviderSummary[] {
  return listProviderDefinitions().map(provider => ({ name: provider.name }))
}

export function shouldPublishPluginHostCapabilities() {
  return isStageTamagotchi()
}
