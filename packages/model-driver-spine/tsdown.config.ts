import { defineConfig } from 'tsdown'

/**
 * The DOM-free half builds to plain ESM artifacts (handover §8.1), exactly like the VRM and MMD drivers: this is
 * what the plugin manifest's `entrypoints.electron` names. Nothing renderer-side may leak in here — the three
 * spine-webgl runtimes and jszip stay behind the mount/provider boundary because main must never grow a WebGL
 * graph (or load a runtime bundle for a version it will not parse).
 */
export default defineConfig({
  entry: {
    manifest: 'src/manifest.ts',
    manager: 'src/manager.ts',
  },
  dts: true,
  platform: 'browser',
  treeshake: true,
})
