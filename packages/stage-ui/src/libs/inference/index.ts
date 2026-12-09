/**
 * Application-facing local inference surface.
 *
 * Everything this barrel used to own — the engine clients, the model cache
 * utilities, the Laya System-1 facade — now lives either in
 * `@proj-airi/inference-sdk` (the host: gate, ledger, residency host, wire and
 * engine contract) or in the `plugins/inference-*` package that owns the
 * engine. It is re-exported here for the app.
 *
 * `./runtime` is imported first, for its side effect: it hands the SDK this
 * app's worker entry points, reactive status sink and native model cache. It
 * must be configured before any client runs, so app modules should keep
 * importing this barrel (never an engine plugin path directly).
 */

import './runtime'
// After `./runtime`: the stores read the native bridge it injects.
import './stores'
// After `./runtime`, never before: registration is data, but resolving an
// engine it registers will spawn a worker whose URL `./runtime` configures.
import './provider-registry'

// The engine directory: the registrations themselves, plus the singletons the
// four factory-only engines need. Listed first because it is the app's half of
// the seam; the plugin re-exports below are the raw clients it registers.
export * from './provider-registry'

// Engine clients ship with their engine plugin; listed here so app modules keep
// importing this barrel and never a plugin path directly.
export * from '@proj-airi/inference-kokoro'
export * from '@proj-airi/inference-needle/needle/client'
export * from '@proj-airi/inference-onnxruntime/laya/client'
export * from '@proj-airi/inference-onnxruntime/laya/engine'
export * from '@proj-airi/inference-onnxruntime/moss/client'
export * from '@proj-airi/inference-onnxruntime/pocket-tts/client'
export * from '@proj-airi/inference-sdk'
export * from '@proj-airi/inference-transformers/attention-guard/client'
export * from '@proj-airi/inference-transformers/background-removal/client'
export * from '@proj-airi/inference-transformers/blip/client'
export * from '@proj-airi/inference-transformers/moondream/client'
export * from '@proj-airi/inference-transformers/whisper/client'
export * from '@proj-airi/inference-web-llm/web-llm/channel'
export * from '@proj-airi/inference-web-llm/web-llm/client'
export * from '@proj-airi/inference-web-rwkv/web-rwkv/client'
