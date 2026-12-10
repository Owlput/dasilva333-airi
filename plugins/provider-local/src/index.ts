/**
 * On-device provider definitions, one directory per engine.
 *
 * The sibling of `@proj-airi/provider-online`, split from it by transport rather than
 * by shape: these providers run in the renderer (a WebGPU worker, a WASM session, a
 * browser API) or against a device endpoint, where those ones speak HTTP to a vendor.
 * Both hand the application the same `ProviderDefinition`, so the app holds one table
 * and no engine knowledge.
 *
 * The engine clients themselves stay in `plugins/inference-*`. A definition here is the
 * catalog entry, the config schema its form is drawn from, and the factory that turns
 * that config into a provider — not the model, the worker or the weights.
 */

// Side-effect imports: each engine registers itself with `defineProvider`, so the
// catalogue is complete once this module has been evaluated.
export * from './providers'
