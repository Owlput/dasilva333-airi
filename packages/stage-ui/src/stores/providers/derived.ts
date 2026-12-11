/**
 * Catalogue queries for provider services: `providerProvides(providerId,
 * PROVIDER_SERVICES.silentSpeech)` and `providerOffering(PROVIDER_SERVICES.salienceProbe)`.
 */

import type { ProviderService } from '@proj-airi/inference-sdk/provider-services'

import { getProviderDefinition, listProviderDefinitions } from './catalog'

/** Whether `providerId` declares `service` in `provides`. Unknown ids answer `false`. */
export function providerProvides(providerId: string | undefined, service: ProviderService): boolean {
  if (!providerId)
    return false
  return getProviderDefinition(providerId)?.provides?.includes(service) ?? false
}

/** The lowest-`order` provider declaring `service`, or `undefined`. */
export function providerOffering(service: ProviderService): string | undefined {
  return listProviderDefinitions()
    .filter(definition => definition.provides?.includes(service) ?? false)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0]
    ?.id
}
