import type { SdkDefinition } from '@proj-airi/platform'

import type { InferenceRemoteEnvironment } from './inference-remote'
import type {
  InferenceSourceResolver,
  InferenceSourceRunRequest,
  ProviderListing,
  SourceBackedInferenceRun,
} from './inference-source-runs'
import type { InferenceProvider, Modality, ModalityValue, ProviderQuery } from './provider-contract'

import {
  createInferenceRemoteService,
  listPlacedProviders,
  parseRemoteProviderId,
  startRemoteSourceRun,
} from './inference-remote'
import {
  createLocalSourceRun,
  InferenceSourceRunService,
} from './inference-source-runs'
import { findProviders } from './provider-contract'

/**
 * The capability-query surface a host hands to a consumer. Consumers name
 * what they need (kind, reads, writes, shape); they never resolve an SDK
 * registry or a provider id directly.
 */
export interface InferenceApi {
  findProviders: <W extends Modality>(query: ProviderQuery & { writes: W }) => Promise<InferenceProvider<W>[]>
  /**
   * Providers the local inference SDK can place, local and remote. The id is
   * the call handle: changing it to a remote id changes placement without a
   * different invocation API. Local-only callers can keep using findProviders.
   */
  listProviders: <W extends Modality>(query: ProviderQuery & { writes: W }) => Promise<ProviderListing[]>
  /** Run a source-backed transformation through the selected provider id. */
  runFromSource: <W extends Modality>(
    request: InferenceSourceRunRequest & { writes: W },
  ) => Promise<SourceBackedInferenceRun<ModalityValue[W]>>
}

export interface InferenceApiOptions {
  sourceResolver?: InferenceSourceResolver
  remote?: InferenceRemoteEnvironment
}

/** A host-owned facade over the inference provider directory. */
export function createInferenceApi(
  options: InferenceApiOptions = {},
  runs = new InferenceSourceRunService(options.sourceResolver),
): InferenceApi {
  return {
    findProviders: query => findProviders(query),
    listProviders: query => listPlacedProviders(options.remote, query),
    async runFromSource(request) {
      const remote = parseRemoteProviderId(request.providerId)
      if (remote) {
        if (!options.remote)
          throw new Error('The local inference SDK has no remote inference environment.')
        return await startRemoteSourceRun(options.remote, {
          ...request,
          instanceId: remote.instanceId,
          providerId: remote.providerId,
        }) as SourceBackedInferenceRun<ModalityValue[typeof request.writes]>
      }
      const handle = await runs.start({
        providerId: request.providerId,
        sourceId: request.sourceId,
        ...(request.profileId === undefined ? {} : { profileId: request.profileId }),
      })
      return createLocalSourceRun<ModalityValue[typeof request.writes]>(handle)
    },
  }
}

export const INFERENCE_SDK_IDENTITY = 'inference'

/** The platform contribution that makes the inference API available through lookup. */
export function createInferenceSdkDefinition(options: InferenceApiOptions = {}): SdkDefinition {
  return {
    identity: INFERENCE_SDK_IDENTITY,
    declaration: { service: 'inference' },
    start: () => {
      const runs = new InferenceSourceRunService(options.sourceResolver)
      const service = createInferenceRemoteService(runs)
      return {
        api: createInferenceApi(options, runs),
        receive: service.receive,
        async stop() {
          service.dispose()
          await runs.dispose()
        },
      }
    },
  }
}
