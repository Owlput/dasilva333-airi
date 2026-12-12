/**
 * The online provider plugin: the cloud vendor catalogue plus the app half its
 * definitions ask for.
 *
 * - the app pulls it with `pullProviderPlugins` when it needs the catalogue; nothing
 *   imports this package by name except the plugin glob
 * - `install` hands the definitions the session id, credential renewal and shared
 *   credential they cannot read themselves
 */

import { defineProviderPlugin } from '@proj-airi/inference-sdk/provider-plugin'

import { listProviders } from './providers'
import { configureProviderOnline } from './runtime'

export default defineProviderPlugin({
  id: 'provider-online',
  providers: listProviders(),

  install(host) {
    configureProviderOnline(host.session)
  },
})
