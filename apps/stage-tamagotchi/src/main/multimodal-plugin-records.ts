import type { MultimodalRuntimePluginRecord } from '@proj-airi/multimodal-sdk/plugin-host'

/** Electron-main multimodal providers, discovered by the plugin SDK runtime host. */
export const TAMAGOTCHI_MAIN_MULTIMODAL_RUNTIME_RECORDS: MultimodalRuntimePluginRecord[] = [
  {
    id: 'ai.moeru.multimodal-electron-screen-capture-main',
    name: 'multimodal-electron-screen-capture-main',
    load: async () => await import('../../../../packages/multimodal/electron-screen-capture/src/plugin-main'),
  },
]
