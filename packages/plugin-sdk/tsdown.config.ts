import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/types.ts',
    'src/plugin-host/index.ts',
    'src/plugin-host/runtimes/node/index.ts',
    'src/plugin-host/runtimes/web/index.ts',
  ],
  // `eager`: multi-entry build; deferred dts emit fails on shared chunks across entries.
  dts: { eager: true },
  format: 'esm',
})
