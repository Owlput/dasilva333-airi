/**
 * The on-device engines, installed without the provider catalogue.
 *
 * - the app installs this plugin eagerly; the provider plugin beside it is pulled only
 *   when the app needs a catalogue, so the two may not be loaded together
 * - nothing here is a vendor: `registerLocalEngines` hands over data (a manifest and a
 *   loader), and the four services are capabilities the application defines and asks for
 *   by name, so a catalogue that was never pulled still leaves voice input, the memory
 *   index's worker and motion export installed
 * - registering is data only; the first `resolveProvider` spawns the engine's worker
 */

import { defineProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'

import {
  configureEmbeddingStatusSink,
  exportFlowMDMToVRMA,
  registerLocalEngines,
  searchWorker,
  streamWebSpeechAPITranscription,
} from './inference'

export default defineProviderPlugin({
  id: 'inference-engines',
  providers: [],

  install(host) {
    registerLocalEngines()

    host.addService('streamInputTranscription', streamWebSpeechAPITranscription)
    host.addService('configureEmbeddingStatusSink', configureEmbeddingStatusSink)
    host.addService('embeddingSearchWorker', searchWorker)
    host.addService('exportMotionToVRMA', exportFlowMDMToVRMA)
  },
})
