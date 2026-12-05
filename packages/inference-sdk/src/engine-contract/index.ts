/**
 * The engine contract: what a local inference engine is, and what it implements.
 *
 * `./taxonomy` names the axes a network can be described on; `./manifest` is the
 * declaration an engine publishes before any of its code runs; `./lifecycle` is
 * the interface it implements. The SDK owns the contract and the host,
 * `plugins/inference-*` own the engines — the same split as
 * `@proj-airi/stage-renderer-sdk` and the model drivers.
 */

export * from './lifecycle'
export * from './manifest'
export * from './registry'
export * from './taxonomy'
