import type { MultimodalRuntimePluginRecord } from '@proj-airi/multimodal-sdk/plugin-host'

/** Browser-target providers used by stage-ui's Node suite through the plugin SDK host. */
export const STAGE_UI_TEST_MULTIMODAL_RUNTIME_RECORDS: MultimodalRuntimePluginRecord[] = [
  {
    id: 'ai.moeru.multimodal-source-browser-capture',
    name: 'multimodal-source-browser-capture',
    load: async () => await import('../multimodal/source-browser-capture/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-audio-capture',
    name: 'multimodal-audio-capture',
    load: async () => await import('../multimodal/audio-capture/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-source-image-file',
    name: 'multimodal-source-image-file',
    load: async () => await import('../multimodal/source-image-file/src/plugin'),
  },
  {
    id: 'ai.moeru.multimodal-input',
    name: 'multimodal-input',
    load: async () => await import('../multimodal/input/src/plugin'),
  },
]
