import { defineConfig } from 'vitest/config'

/**
 * Node environment on purpose: the package is transport-agnostic, so nothing
 * here needs a DOM or a real `Worker`. The Eventa transport suite installs a
 * stub `self` for the worker half of its in-process pair.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
