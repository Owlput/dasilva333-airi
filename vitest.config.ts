import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      'apps/server',
      'apps/stage-tamagotchi',
      'apps/stage-edge',
      'packages/stage-ui',
      'packages/ui',
      'packages/stage-layouts',
      'packages/stage-pages',
      'packages/stage-shared',
      'packages/plugin-sdk',
      'packages/cap-vite',
      'packages/vite-plugin-warpdrive',
      'packages/audio-pipelines-transcribe',
      'packages/pipelines-audio',
      'packages/server-runtime',
      'packages/channel-core',
      'plugins/live2d-runtime',
      'plugins/mediapipe-perception',
      'packages/i18n',
      'packages/stage-renderer-sdk',
    ],
  },
})
