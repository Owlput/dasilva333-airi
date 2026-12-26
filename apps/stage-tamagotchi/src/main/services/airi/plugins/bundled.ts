/**
 * The bundled plugin records of the MAIN instance (§5.1, §8.2).
 *
 * The build writes each first-party driver as a directory below the app's
 * `runtime-drivers` resources: a plugin manifest, the Electron-main manager
 * bundle, and the renderer runtime bundle. Discovery and loading therefore use
 * the same package/source contract as a user-installed plugin; there is no
 * compile-time manager import or driver-id list here.
 */
import { createDirectorySource } from '@proj-airi/plugin-sdk/plugin-host/node'

export function mainBundledPluginSources(dir: string) {
  return [
    createDirectorySource({
      id: 'bundled',
      dir,
      category: 'bundled',
      runtime: 'electron',
    }),
  ]
}
