/**
 * Application-facing inference surface.
 *
 * Re-exports the SDK, the profile/storage helpers, and the two app-side seams:
 * `./host` (capabilities the app supplies) and `./engine` (resolve/load/readiness).
 * Which providers exist is decided by the composition root
 * (`apps/<app>/src/providers.ts`), which registers them with the SDK directory.
 *
 * Importing this barrel runs two side effects first: `./runtime` hands the SDK this
 * app's status sink and native model cache, and `./stores` registers the model cache
 * stores. Both must be configured before any engine client runs.
 */

import './runtime'
import './stores'

export * from './engine'
export * from './host'
export * from './profiles'
export * from './provider-storage'
export * from '@proj-airi/inference-sdk'
