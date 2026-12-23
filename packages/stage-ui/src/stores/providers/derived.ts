/** Catalogue queries for provider services: `providerProvides(providerId, PROVIDER_SERVICES.silentSpeech)`. */

import type { ProviderService } from '@proj-airi/inference-sdk/provider-services'

import { getProviderDefinition, listProviderDefinitions } from './catalog'

/** Whether `providerId` declares `service` in `provides`. Unknown ids answer `false`. */
export function providerProvides(providerId: string | undefined, service: ProviderService): boolean {
  if (!providerId)
    return false
  return getProviderDefinition(providerId)?.provides?.includes(service) ?? false
}

/**
 * The only provider declaring `service`, or `undefined` when none or several do.
 *
 * A service is a fact about a provider, not a preference, so this never ranks: an
 * ambiguous service answers `undefined` rather than a first match.
 */
export function providerDeclaring(service: ProviderService): string | undefined {
  const declared = listProviderDefinitions().filter(definition => definition.provides?.includes(service) ?? false)
  return declared.length === 1
    ? declared[0].id
    : undefined
}

/**
 * The model a provider starts on: the one it declares for a fresh profile, else the first
 * it lists for the task. Answers `''` when it declares neither.
 */
export function providerDefaultModel(providerId: string | undefined, task = 'speech'): string {
  if (!providerId)
    return ''
  const definition = getProviderDefinition(providerId)
  return definition?.defaults?.model || definition?.taskModels?.[task]?.[0]?.id || ''
}
