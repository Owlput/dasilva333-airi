/**
 * The web platform's bundled driver records (redesign v27).
 *
 * The twin of desktop main's `services/airi/plugins/bundled.ts`: a record is not a copy — it imports each
 * package's own `airi_plugin_manifest.json`, so the driver package stays the single source of truth for its
 * identity, its `sdkKeys`, and the entry module the hand-off hands over (§8.2). The manager modules are
 * DOM-free (`assert-main-dom-free`), which is what makes importing them in the boot platform legal on any
 * surface; the mount/panel code only arrives later, through the loader table when an entry is requested.
 *
 * Kept beside the desktop twin's contract, but sourced apart from `plugin-bundled-records.ts`: that file is
 * the provider lane and runs under the plain-Node suite runner; these records belong to the driver host and
 * pull driver subpaths.
 */
import type { BundledPluginEntry } from '@proj-airi/plugin-sdk/plugin-host'

import live2dManifest from '@proj-airi/model-driver-live2d/airi_plugin_manifest.json'
import mmdManifest from '@proj-airi/model-driver-mmd/airi_plugin_manifest.json'
import spineManifest from '@proj-airi/model-driver-spine/airi_plugin_manifest.json'
import vrmManifest from '@proj-airi/model-driver-vrm/airi_plugin_manifest.json'

import { LIVE2D_DRIVER_ID } from '@proj-airi/model-driver-live2d'
import { MMD_DRIVER_ID } from '@proj-airi/model-driver-mmd'
import { SPINE_DRIVER_ID } from '@proj-airi/model-driver-spine'
import { VRM_DRIVER_ID } from '@proj-airi/model-driver-vrm'

export const WEB_DRIVER_RECORDS: BundledPluginEntry[] = [
  {
    manifest: live2dManifest as BundledPluginEntry['manifest'],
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

/** §8.2 identity: the plugin id equals the driver id, so the addresses to ensure are the driver ids. */
export const WEB_DRIVER_IDS = [
  LIVE2D_DRIVER_ID,
  VRM_DRIVER_ID,
  MMD_DRIVER_ID,
  SPINE_DRIVER_ID,
]
