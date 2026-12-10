/**
 * Inference composition root. Imported for its side effect from `./main.ts`, before
 * the first `useProvidersStore()`.
 *
 * Three registrations, in order:
 *
 * 1. `setProviderDefinitionSource` - the settings catalogue of provider definitions.
 * 2. `configureProviderOnline` - the runtime hooks online definitions ask for
 *    (active session, credential refresh, shared credential).
 * 3. `registerLocalEngines` + `configureInferenceHost` - the local engine directory,
 *    and the capabilities `packages/` can only declare.
 *
 * Adding a vendor is one directory in `plugins/provider-online` or
 * `plugins/provider-local`; this file changes only for a new package.
 */

import {
  configureEmbeddingStatusSink,
  exportFlowMDMToVRMA,
  registerLocalEngines,
  searchWorker,
  streamWebSpeechAPITranscription,
} from '@proj-airi/provider-local/inference'
import { listProviders as listLocalProviders } from '@proj-airi/provider-local/providers'
import { configureProviderOnline } from '@proj-airi/provider-online'
import { listProviders as listOnlineProviders } from '@proj-airi/provider-online/providers'
import { streamAliyunTranscription } from '@proj-airi/provider-online/providers/aliyun-nls-transcription'
import { configureInferenceHost } from '@proj-airi/stage-ui/libs/inference'
import { getProviderRuntimeHooks } from '@proj-airi/stage-ui/libs/providers'
import { setProviderDefinitionSource } from '@proj-airi/stage-ui/stores/providers/catalog'

/** What `packages/` declares but cannot implement. See `libs/inference/host.ts`. */
const LOCAL_ENGINE_CAPABILITIES = {
  streamInputTranscription: streamWebSpeechAPITranscription,
  configureEmbeddingStatusSink,
  embeddingSearchWorker: searchWorker,
  exportMotionToVRMA: exportFlowMDMToVRMA,
  // Realtime vendors keep their own socket; the hearing store dispatches to these by
  // provider id instead of the xsai generation path.
  streamTranscriptionExecutors: {
    'aliyun-nls-transcription': streamAliyunTranscription,
  },
}

// 1. The settings catalogue: one table of provider definitions, drawn as forms.
setProviderDefinitionSource(() => [
  ...listOnlineProviders(),
  ...listLocalProviders(),
])

// 2. Session id, credential refresh, shared credential.
configureProviderOnline(getProviderRuntimeHooks())

// 3. Local engine directory + host capabilities. Registration is data only; the first
// `resolveProvider` call is what spawns a worker.
registerLocalEngines()
configureInferenceHost(LOCAL_ENGINE_CAPABILITIES)
