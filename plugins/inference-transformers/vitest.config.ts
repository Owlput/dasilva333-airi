import { join } from 'node:path'

import { defineConfig } from 'vitest/config'

/**
 * The clients read cached WebGPU capabilities and the perf tracer from
 * `@proj-airi/stage-shared`. The workspace package is source-only (no build
 * artifact), so it is aliased to source here for the same reason
 * `packages/inference-sdk` aliases it.
 */
const stageShared = join(import.meta.dirname, '..', '..', 'packages', 'stage-shared', 'src')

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
