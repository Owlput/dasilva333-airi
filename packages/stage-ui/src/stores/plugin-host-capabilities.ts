import { listProviderDefinitions } from './providers/catalog'

export interface PluginHostProviderSummary {
  name: string
}

export function listProvidersForPluginHost(): PluginHostProviderSummary[] {
  return listProviderDefinitions().map(provider => ({ name: provider.name }))
}
