import type { SdkDefinition } from '@proj-airi/platform'

import type { InferenceProvider, Modality, ProviderQuery } from './provider-contract'

import { findProviders } from './provider-contract'

/**
 * The capability-query surface a host hands to a consumer. Consumers name
 * what they need (kind, reads, writes, shape); they never resolve an SDK
 * registry or a provider id directly.
 */
export interface InferenceApi {
  findProviders: <W extends Modality>(query: ProviderQuery & { writes: W }) => Promise<InferenceProvider<W>[]>
}

/** A host-owned facade over the inference provider directory. */
export function createInferenceApi(): InferenceApi {
  return {
    findProviders: query => findProviders(query),
  }
}

export const INFERENCE_SDK_IDENTITY = 'inference'

/** The platform contribution that makes the inference API available through lookup. */
export function createInferenceSdkDefinition(): SdkDefinition {
  return {
    identity: INFERENCE_SDK_IDENTITY,
    declaration: { service: 'inference' },
    start: () => ({ api: createInferenceApi() }),
  }
}
