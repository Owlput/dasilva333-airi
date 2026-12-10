/**
 * The provider-definition types, re-exported so a vendor directory writes
 * `from '../../types'` exactly as it does in `@proj-airi/provider-online`.
 *
 * They live in that package's `./definition` subpath (see the note there): both
 * catalogues register into one `defineProvider` table, and the contract is not
 * online-specific.
 */

export type {
  ModelInfo,
  ProviderDefinition,
  ProviderExtraMethods,
  ProviderInstance,
  ProviderTranslationFn,
  ProviderValidationResult,
  System1Answer,
  System1Provider,
  System1Response,
  VoiceInfo,
} from '@proj-airi/provider-online/definition'
export { ProviderValidationCheck } from '@proj-airi/provider-online/definition'
