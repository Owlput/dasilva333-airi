/**
 * Engine handles: resolve a registered provider by id, load it, ask whether it is
 * resident.
 *
 * `resolveProvider` answers the SDK's `ProviderRuntime`. The extra members below are
 * the engine's own — `activate` is optional in the contract, `state` and `loaded`
 * are not in it at all — so they are typed here rather than cast at every call site.
 *
 * Usage:
 *
 * ```ts
 * // readiness badge
 * isEngineReady.value = await isEngineLoaded('kokoro')
 *
 * // download button — throws the contract's failure (AbortError when cancelled)
 * await activateEngine('kokoro', { profileId, model, onProgress })
 *
 * // the resident model and the force-reload switch
 * const engine = await resolveResidentEngine('whisper')
 * if (engine.state === 'ready' && engine.loaded?.model === model) return
 * ```
 */

import type {
  ContractResult,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderRuntime,
} from '@proj-airi/inference-sdk/provider-contract'

import { resolveProvider, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'

import { ensureEnginesLoaded } from './engines'

/** The lifecycle state a local engine reports about its worker. */
export interface EngineState {
  readonly state?: string
}

/** A registered provider, plus the readiness flag the UI reads off it. */
export type LocalEngine = ProviderRuntime & EngineState

/**
 * An engine that holds weights, with the two fields its settings page reads:
 * `loaded.model` (which model is resident) and `force` (reload an already-loaded
 * model). Both are the engine's bookkeeping, not contract promises.
 */
export interface ResidentEngine extends LocalEngine {
  readonly loaded?: { model?: string }
  activate?: (
    options?: ProviderActivationOptions & { force?: boolean },
  ) => Promise<ContractResult<ProviderActivationReport>>
}

/** Resolve one engine by the id its manifest declares. */
export async function resolveEngine(engineId: string): Promise<LocalEngine> {
  await ensureEnginesLoaded()
  return await resolveProvider(engineId) as LocalEngine
}

/** Resolve one engine, keeping `loaded.model` and `force` in view. */
export async function resolveResidentEngine(engineId: string): Promise<ResidentEngine> {
  await ensureEnginesLoaded()
  return await resolveProvider(engineId) as ResidentEngine
}

/**
 * Load the engine's weights and wait for them to be resident.
 *
 * Throws the contract's failure: `AbortError` when the signal aborts, a classified
 * code otherwise. Throws when the engine declares no activation step.
 */
export async function activateEngine(
  engineId: string,
  options?: ProviderActivationOptions,
): Promise<void> {
  const engine = await resolveEngine(engineId)
  if (!engine.activate) {
    throw new Error(
      `[inference] Engine "${engineId}" declares no activation step, so there is nothing to download. `
      + 'Its first invoke is its load.',
    )
  }
  unwrapContractResult(await engine.activate(options))
}

/** `state === 'ready'`. An engine that fails to resolve answers `false`. */
export async function isEngineLoaded(engineId: string): Promise<boolean> {
  try {
    return (await resolveEngine(engineId)).state === 'ready'
  }
  catch {
    return false
  }
}
