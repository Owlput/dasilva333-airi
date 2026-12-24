import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/platform-sdks.e2e.test.ts', 'src/runtime-driver.e2e.test.ts', 'src/sdk-lookup.e2e.test.ts'],
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
})
