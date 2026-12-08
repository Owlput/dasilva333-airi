/**
 * The engine contract: what a local inference engine is, and what it implements.
 *
 * `./taxonomy` names the axes a network can be described on; `./manifest` is the
 * declaration an engine publishes before any of its code runs; `./artifacts` is
 * the value each modality produces, `./stream` is how a result arrives — and the
 * catalog an engine offers when asked, beside the interface that answers for it —
 * and `./wav` is the one container an audio consumer asks for; `./lifecycle` is
 * the interface an engine implements; `./settings` is what an instance may be
 * configured with, and how those values are typed and checked. The SDK owns the contract
 * and the host, `plugins/inference-*` own the engines — the same split as
 * `@proj-airi/stage-renderer-sdk` and the model drivers.
 */

export * from './artifacts'
export * from './lifecycle'
export * from './manifest'
export * from './registry'
export * from './settings'
export * from './stream'
export * from './taxonomy'
export * from './wav'
