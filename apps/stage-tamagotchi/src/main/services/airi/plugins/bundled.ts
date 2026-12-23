/**
 * The bundled plugin records of the MAIN instance (§5.1, §8.2).
 *
 * Bundling is the only install mode that reaches first-party code, and the record is not a copy: it imports the
 * package's own `airi_plugin_manifest.json`, so the driver package is the single source of truth for its identity,
 * its `sdkKeys` and the entry module the hand-off hands over. The `model-drivers` hook extracts
 * `{ manifest, createManager }` from that module exactly as it would from bytes on disk (§7.1).
 */
import type { BundledPluginEntry } from '@proj-airi/plugin-sdk/plugin-host'

import live2dManifest from '@proj-airi/model-driver-live2d/airi_plugin_manifest.json'
import mmdManifest from '@proj-airi/model-driver-mmd/airi_plugin_manifest.json'
import spineManifest from '@proj-airi/model-driver-spine/airi_plugin_manifest.json'
import vrmManifest from '@proj-airi/model-driver-vrm/airi_plugin_manifest.json'

import { createBundledSource } from '@proj-airi/plugin-sdk/plugin-host'

export function mainBundledPluginSources() {
  const entries: BundledPluginEntry[] = [
    {
      // The JSON import is structurally the grammar; the platform validates it for real (§4.2),
      // and the §8.2 identity assertion (plugin id === driver id) is the hook's job.
      manifest: live2dManifest as BundledPluginEntry['manifest'],
      // RFC 0002 keeps its manager module DOM-free (`assert-main-dom-free`), so importing it
      // here executes nothing that reaches for a window.
      load: async () => await import('@proj-airi/model-driver-live2d/manager'),
    },
    {
      manifest: vrmManifest as BundledPluginEntry['manifest'],
      load: async () => await import('@proj-airi/model-driver-vrm/manager'),
    },
    {
      manifest: mmdManifest as BundledPluginEntry['manifest'],
      load: async () => await import('@proj-airi/model-driver-mmd/manager'),
    },
    {
      manifest: spineManifest as BundledPluginEntry['manifest'],
      load: async () => await import('@proj-airi/model-driver-spine/manager'),
    },
  ]
  return [
    createBundledSource('bundled', entries),
  ]
}
