/**
 * Application-facing local inference surface.
 *
 * Everything this barrel used to own — the engine adapters, the model cache
 * utilities, the Laya System-1 facade — now lives in `@proj-airi/inference-sdk`
 * and is re-exported from here for the app.
 *
 * `./runtime` is imported first, for its side effect: it hands the SDK this
 * app's worker entry points, reactive status sink and native model cache. It
 * must be configured before any adapter is imported, so app modules should keep
 * importing this barrel (never an adapter path directly).
 */

import './runtime'

export * from '@proj-airi/inference-sdk'
