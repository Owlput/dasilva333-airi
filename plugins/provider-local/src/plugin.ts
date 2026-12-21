/**
 * The local provider plugin: the on-device catalogue.
 *
 * - the app installs it with `installProviderPlugins` or `pullProviderPlugins`; nothing
 *   imports this package by name except the plugin glob
 * - `providers` is the catalogue and nothing else. The engines and the capabilities they
 *   serve live in `./engines`, installed on their own, so pulling this plugin late does
 *   not remove voice input or the memory index's worker from the app
 */

import { defineProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'
import { defineStoragePlugin } from '@proj-airi/storage-sdk/plugin'

import { listProviders } from './providers'
import { configureProviderLocalSecureStorage } from './runtime'

export default defineProviderPlugin({
  id: 'provider-local',
  providers: listProviders(),
})

export const storagePlugin = defineStoragePlugin({
  id: 'provider-local',
  install(handle) {
    configureProviderLocalSecureStorage(handle)
    return () => configureProviderLocalSecureStorage(undefined)
  },
})
