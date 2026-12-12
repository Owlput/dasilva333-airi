/**
 * Application-facing inference surface.
 *
 * Re-exports the SDK, the profile/storage helpers, and the app-side seams: `./host`
 * (services a plugin installs), `./plugin-host` (the host that receives them),
 * `./catalogue` (pulling the provider modules on demand), and `./engine`
 * (resolve/load/readiness).
 *
 * Importing this barrel runs two side effects first: `./runtime` hands the SDK this
 * app's status sink and native model cache, and `./stores` registers the model cache
 * stores. Both must be configured before any engine client runs.
 */

import './runtime'
import './stores'

export * from './catalogue'
export * from './engine'
export * from './engines'
export * from './host'
export * from './plugin-host'
export * from './profiles'
export * from './provider-storage'
export * from '@proj-airi/inference-sdk'
