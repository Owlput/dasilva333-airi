// NOTICE: same `*.vue` shim convention as `packages/stage-ui/env.d.ts`; under the patched
// vue-tsc/TS6 bridge, TS module resolution of relative `.vue` imports needs the ambient
// declaration (Vite 8 no longer ships one in `vite/client`).
declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  // eslint-disable-next-line ts/no-empty-object-type -- shim follows the repo-wide SFC declare-module shape (packages/stage-ui/env.d.ts)
  const component: DefineComponent<{}, {}, unknown>
  export default component
}
