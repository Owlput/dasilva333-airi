import type { MultimodalRuntimePluginRecord } from '@proj-airi/multimodal-sdk/plugin-host'

/** Renderer-target multimodal providers, discovered by the plugin SDK runtime host. */
export const TAMAGOTCHI_MULTIMODAL_RUNTIME_RECORDS: MultimodalRuntimePluginRecord[] = [
  {
    id: 'ai.moeru.multimodal-source-browser-capture',
    name: 'multimodal-source-browser-capture',
    load: async () => await import('../../../../../packages/multimodal/source-browser-capture/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-audio-capture',
    name: 'multimodal-audio-capture',
    load: async () => await import('../../../../../packages/multimodal/audio-capture/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-source-image-file',
    name: 'multimodal-source-image-file',
    load: async () => await import('../../../../../packages/multimodal/source-image-file/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-input',
    name: 'multimodal-input',
    load: async () => await import('../../../../../packages/multimodal/input/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-electron-screen-capture-renderer',
    name: 'multimodal-electron-screen-capture-renderer',
    load: async () => await import('../../../../../packages/multimodal/electron-screen-capture/src/plugin-renderer'),
  },
]
