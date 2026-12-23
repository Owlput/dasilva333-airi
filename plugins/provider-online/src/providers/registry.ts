import type { ProviderDefinition } from '../types'

import { orderBy } from 'es-toolkit'

const providerRegistry = new Map<string, ProviderDefinition<never>>()

export function listProviders(): ProviderDefinition[] {
  const providerDefs = Array.from(providerRegistry.values()).map(def => ({ order: 99999, ...def }))
  const sorted = orderBy(providerDefs, [
    p => p.order,
    'name',
  ], ['asc', 'asc'])
  return sorted as unknown as ProviderDefinition[]
}

export function getDefinedProvider(id: string): ProviderDefinition | undefined {
  return providerRegistry.get(id) as unknown as ProviderDefinition | undefined
}

/**
 * Register a provider definition under its `id` and return it.
 * `listProviders()` returns the registry sorted by `order`, then `name`.
 */
export function defineProvider<T>(definition: ProviderDefinition<T>): ProviderDefinition<T> {
  const provider = {
    ...definition,
  }

  providerRegistry.set(definition.id, definition as unknown as ProviderDefinition<never>)

  return provider
}
