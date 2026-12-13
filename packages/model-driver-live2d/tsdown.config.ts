import { defineConfig } from 'tsdown'

/**
 * The DOM-free half builds to plain ESM artifacts (handover §8.1): this is what
 * the plugin manifest's `entrypoints.electron` names, so a disk-installed
 * version of this package ships real bytes, and the bundled record hands over
 * the same pair `{ manifest, createManager }` the entry module exports.
 * The renderer halves (mount/panels/picker/import/locales) stay TS source —
 * the app's loader table compiles them (§7.3).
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
