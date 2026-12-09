/**
 * Kokoro TTS main-thread surface.
 *
 * The worker entry is deliberately not re-exported: importing this module from
 * app code must not pull the provider into the main chunk. Reach the worker by its
 * own path (`@proj-airi/inference-kokoro/kokoro/worker.ts`) and the model
 * catalog through `@proj-airi/inference-kokoro/models`.
 */

export * from './kokoro/client'
