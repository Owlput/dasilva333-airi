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

import { listProviders } from './providers'

export default defineProviderPlugin({
  id: 'provider-local',
  providers: listProviders(),
})
