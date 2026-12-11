/**
 * The local provider plugin: the on-device catalogue plus the engines behind it.
 *
 * - the app installs it with `installProviderPlugins`; nothing imports this package by
 *   name except the plugin glob
 * - `providers` is the catalogue; `install` registers the engines and the services the
 *   app calls through `libs/inference/host`
 */

import { defineProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'

import {
  configureEmbeddingStatusSink,
  exportFlowMDMToVRMA,
  registerLocalEngines,
  searchWorker,
  streamWebSpeechAPITranscription,
} from './inference'
import { listProviders } from './providers'

export default defineProviderPlugin({
  id: 'provider-local',
  providers: listProviders(),

  install(host) {
    // Registration is data only; the first `resolveProvider` call spawns a worker.
    registerLocalEngines()

    host.addService('streamInputTranscription', streamWebSpeechAPITranscription)
    host.addService('configureEmbeddingStatusSink', configureEmbeddingStatusSink)
    host.addService('embeddingSearchWorker', searchWorker)
    host.addService('exportMotionToVRMA', exportFlowMDMToVRMA)
  },
})
