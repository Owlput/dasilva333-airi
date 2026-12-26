/**
 * The local provider plugin: the on-device catalogue.
 *
 * - `providers` is the catalogue; `install` also contributes the local engine
 *   registrations and the capabilities the application asks for by name
 * - engine clients and workers remain dependencies under `plugins/inference-*`
 */

import { defineProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'
import { defineStoragePlugin } from '@proj-airi/storage-sdk/plugin'

import {
  configureEmbeddingStatusSink,
  registerLocalEngines,
  searchWorker,
  streamWebSpeechAPITranscription,
} from './inference'
import { listProviders } from './providers'
import { configureProviderLocalSecureStorage } from './runtime'

export default defineProviderPlugin({
  id: 'provider-local',
  providers: listProviders(),

  install(host) {
    registerLocalEngines()

    host.addService('streamInputTranscription', streamWebSpeechAPITranscription)
    host.addService('configureEmbeddingStatusSink', configureEmbeddingStatusSink)
    host.addService('embeddingSearchWorker', searchWorker)
  },
})

export const storagePlugin = defineStoragePlugin({
  id: 'provider-local',
  install(handle) {
    configureProviderLocalSecureStorage(handle)
    return () => configureProviderLocalSecureStorage(undefined)
  },
})
