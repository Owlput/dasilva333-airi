/**
 * The bundled plugin records of the MAIN instance (§5.1, §8.2).
 *
 * The build writes every first-party plugin as a target package below the app's
 * `runtime-plugins` resources. Discovery and loading therefore use the same
 * package/source contract as a user-installed plugin; there is no compile-time
 * manager import or plugin-id list here.
 */
import { createDirectorySource } from '@proj-airi/plugin-sdk/plugin-host/node'

export function mainBundledPluginSources(dir: string) {
  return [
    createDirectorySource({
      id: 'bundled',
      dir,
      category: 'bundled',
      runtime: 'electron-main',
    }),
  ]
}
