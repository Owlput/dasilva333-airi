/**
 * Engine adapters.
 *
 * Each module binds one local engine's worker to the SDK infrastructure: it
 * opens the Eventa contract, drives the worker through `createGpuWorkerHost`
 * (single-tenant lifecycle, GPU slot, OOM circuit breaker) and reports status
 * through the host-injected runtime (`../runtime`).
 *
 * The worker scripts themselves are app-side: an adapter asks
 * `createEngineWorker('<kind>')` for a worker and never learns its URL.
 */

export * from './attention-guard'
export * from './background-removal'
export * from './blip'
export * from './kokoro'
export * from './laya'
export * from './moondream'
export * from './moss'
export * from './needle-client'
export * from './pocket-tts'
export * from './vad'
export * from './web-llm'
export * from './web-llm-channel'
export * from './web-rwkv'
export * from './whisper'
