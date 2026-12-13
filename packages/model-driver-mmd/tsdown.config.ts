import { defineConfig } from 'tsdown'

/**
 * The DOM-free half builds to plain ESM artifacts (handover §8.1), exactly like the VRM driver: this is what the
 * plugin manifest's `entrypoints.electron` names. Nothing renderer-side may leak in here — three-stdlib and jszip
 * stay behind the mount/provider boundary because main must never grow a WebGL or WASM graph.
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
