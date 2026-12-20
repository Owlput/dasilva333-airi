import { resolve } from 'node:path'

import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

const repo = resolve(import.meta.dirname, '..', '..', '..')
const source = (name: string) => resolve(repo, 'packages', 'multimodal', name, 'src', 'index.ts')

export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    alias: [
      {
        find: '@proj-airi/multimodal-input',
        replacement: source('input'),
      },
      {
        find: '@proj-airi/multimodal-sdk',
        replacement: source('multimodal-sdk'),
      },
      {
        find: '@proj-airi/multimodal-source-browser-capture',
        replacement: source('source-browser-capture'),
      },
      {
        find: '@proj-airi/multimodal-source-image-file',
        replacement: source('source-image-file'),
      },
    ],
  },
  server: {
    fs: {
      allow: [repo],
    },
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          args: [
            // Chromium's fake microphone gives getUserMedia a real live stream
            // without a physical device. The fake UI grants its permission.
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            // A display source must not wait for a human picker in CI.
            '--auto-select-desktop-capture-source=Entire screen',
            '--enable-usermedia-screen-capturing',
            '--allow-http-screen-capture',
          ],
        },
        contextOptions: {
          permissions: ['microphone'],
        },
      }),
      instances: [
        { browser: 'chromium' },
      ],
    },
  },
})
