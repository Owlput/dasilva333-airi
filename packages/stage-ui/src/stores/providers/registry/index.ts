import type { ComposerTranslation } from 'vue-i18n'

import type { ProviderMetadata } from '../types'

import { listProviderDefinitions } from '../catalog'
import { convertProviderDefinitionsToMetadata } from '../converters'

/**
 * The provider catalogue, as the app sees it.
 *
 * No provider is defined here, and none may be added here. A provider is a
 * `ProviderDefinition` living in `@proj-airi/provider-online` or
 * `@proj-airi/provider-local`, in a directory named after its id; the composition
 * root hands this app the whole table through `setProviderDefinitionSource`
 * (`../catalog`), and this module only converts what it is given.
 *
 * That indirection is the point: no package under `packages/` imports a provider
 * package, so adding a vendor is a change in one provider package plus one line at
 * the composition root, never a change in the app.
 *
 * `currentMetadata` is the caller's already-resolved table. It survives only as the
 * fallback `defaultOptions` for a definition whose config schema yields no defaults,
 * so a caller may omit it and get the same catalogue.
 */
export function createProviderRegistry(
  t: ComposerTranslation,
  currentMetadata: Record<string, ProviderMetadata> = {},
): Record<string, ProviderMetadata> {
  return convertProviderDefinitionsToMetadata(
    listProviderDefinitions(),
    t,
    currentMetadata,
  )
}
