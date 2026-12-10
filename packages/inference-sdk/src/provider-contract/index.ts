/**
 * The provider contract: what a local inference provider is, and what it implements.
 *
 * `./taxonomy` names the axes a network can be described on; `./manifest` is the
 * declaration a provider publishes before any of its code runs; `./artifacts` is
 * the value each modality produces, `./stream` is how a result arrives — and the
 * catalog a provider offers when asked, beside the interface that answers for it —
 * and `./wav` is the one container an audio consumer asks for; `./lifecycle` is
 * the interface a provider implements; `./settings` is what a profile may be
 * configured with, and `./profile` is the identity of the instance that carries
 * those values. The SDK owns the contract and the host, `plugins/inference-*` own
 * the providers — the same split as `@proj-airi/stage-renderer-sdk` and the model
 * drivers.
 */

export * from './artifacts'
export * from './lifecycle'
export * from './manifest'
export * from './profile'
export * from './profile-store'
export * from './registry'
export * from './settings'
export * from './storage'
export * from './stream'
export * from './taxonomy'
export * from './wav'
