import { join } from 'node:path'

import { defineConfig } from 'vitest/config'

/**
 * `coordinator.ts` reads cached WebGPU capabilities from `@proj-airi/stage-shared`.
 * The SDK is source-only (no build artifact), so the workspace package is aliased
 * to source here for the same reason `stage-ui` aliases it.
 */
const stageShared = join(import.meta.dirname, '..', 'stage-shared', 'src')

export default defineConfig({
  resolve: {
    alias: {
      '@proj-airi/stage-shared/webgpu': join(stageShared, 'webgpu', 'index.ts'),
      '@proj-airi/stage-shared': stageShared,
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
