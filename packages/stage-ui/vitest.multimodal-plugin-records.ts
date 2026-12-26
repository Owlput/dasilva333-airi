import type { BundledPluginEntry } from '@proj-airi/plugin-sdk/plugin-host'

import { bundledManifest } from '@proj-airi/multimodal-sdk/plugin-host'

/** Browser-target providers used by stage-ui's Node suite through the plugin SDK platform. */
export const STAGE_UI_TEST_MULTIMODAL_RUNTIME_ENTRIES: BundledPluginEntry[] = [
  {
    manifest: bundledManifest({
      id: 'ai.moeru.multimodal-source-browser-capture',
      name: 'multimodal-source-browser-capture',
      sdkKeys: ['multimodal'],
    }),
    load: async () => await import('../multimodal/source-browser-capture/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.multimodal-audio-capture',
      name: 'multimodal-audio-capture',
      sdkKeys: ['multimodal'],
    }),
    load: async () => await import('../multimodal/audio-capture/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.multimodal-source-image-file',
      name: 'multimodal-source-image-file',
      sdkKeys: ['multimodal'],
    }),
    load: async () => await import('../multimodal/source-image-file/src/plugin'),
  },
  {
    manifest: bundledManifest({
      id: 'ai.moeru.multimodal-input',
      name: 'multimodal-input',
      sdkKeys: ['multimodal'],
    }),
    load: async () => await import('../multimodal/input/src/plugin'),
  },
]
