/**
 * What an engine declares about itself, readable before any of its code runs.
 *
 * Owner: the engine — a `plugins/inference-*` package — implements this; the SDK
 * and the host consume it at registration and before activation. The declaration
 * is data: a host can check requirements and refuse an incompatible contract
 * without spawning a worker or allocating VRAM.
 *
 * What the engine can *offer* is deliberately not here. Models, voices and
 * languages change with a service and a credential, so a caller pulls them from
 * the engine when it needs them (`catalog` in `./stream`) instead of finding them
 * frozen into the registration. An engine that can answer without running —
 * every local one — answers immediately; a remote one answers when asked.
 *
 * The unit is a model, not a provider and not a release: one kind of input in and
 * one kind of output out. Two versions of the same model — `gpt-5.1`, `gpt-5.2` —
 * are one implementation with different configuration, so they are two
 * registrations of it, and a provider is configuration too: it changes where a
 * call goes, not what the engine does. `id` therefore names the configured model,
 * which is what a caller persists and resolves.
 */

import type { Determinism, EngineKind, Modality, Residency, Shape, Statefulness } from './taxonomy'

/**
 * Stable engine identity. Open by design: the SDK enumerates no engines and maps
 * no worker scripts — each engine spawns its own entry — so `id` is the only
 * name that crosses the seam.
 */
export type InferenceEngineId = string

/** The contract revision; only `major` and `minor` decide compatibility. */
export interface InferenceEngineContractVersion {
  major: number
  minor: number
  patch: number
}

/** The revision this package defines; an engine declaring another minor is refused before activation. */
export const INFERENCE_ENGINE_CONTRACT_VERSION: InferenceEngineContractVersion = { major: 0, minor: 1, patch: 0 }

/** What must exist in the runtime before the engine can be activated. */
export interface InferenceEngineRequirements {
  /** Needs a WebGPU adapter (and, for fp16 kernels, `shader-f16`). */
  webgpu?: boolean
  /** Needs WebAssembly. */
  wasm?: boolean
  /** Needs OPFS for its weights. */
  opfs?: boolean
  /** Spawns a worker; false only for a main-thread engine. */
  worker?: boolean
  /** Rough persistent-storage appetite, for the host's quota UI. */
  storageHintBytes?: number
}

/**
 * What an engine presents to the host to announce its presence.
 *
 * Every field is required: an engine that cannot say what it is cannot be
 * resolved by capability, and a host that has to guess would discover the guess
 * was wrong at the first call. Nothing here is about *where* the engine runs —
 * no worker path, no service URL — because the engine owns that binding itself.
 */
export interface InferenceEngineManifest<K extends EngineKind = EngineKind> {
  readonly id: InferenceEngineId
  /** What the engine does with information; decides which interface it must implement. */
  readonly kind: K
  /** Human-facing name for settings and pickers. */
  readonly name: string
  readonly engineVersion: string
  /** Contract revision this engine was built against. */
  readonly contractVersion: InferenceEngineContractVersion
  /** The representations it reads; a multimodal engine names several. */
  readonly reads: ReadonlyArray<Modality>
  /** The representation it writes; an engine produces one. */
  readonly writes: Modality
  readonly shape: Shape
  readonly residency: Residency
  readonly determinism: Determinism
  readonly statefulness: Statefulness
  readonly requirements: InferenceEngineRequirements
}

/** A manifest whose engine converts with fidelity. */
export type ConvertManifest = InferenceEngineManifest<'convert'>
/** A manifest whose engine generates with creativity. */
export type GenerateManifest = InferenceEngineManifest<'generate'>
/** A manifest whose engine picks one outcome from a bounded set. */
export type DecideManifest = InferenceEngineManifest<'decide'>
/** A manifest whose engine reads a signal over time. */
export type MeasureManifest = InferenceEngineManifest<'measure'>

/**
 * Refuse a manifest built against another contract, before any code runs.
 *
 * Same rule as the model-driver contract: `0.x` minors are incompatible, so an
 * engine and a host that disagree refuse instead of discovering it at the first
 * call.
 */
export function isCompatibleEngineManifest(
  manifest: InferenceEngineManifest,
  expected: InferenceEngineContractVersion = INFERENCE_ENGINE_CONTRACT_VERSION,
): boolean {
  const { major, minor } = manifest.contractVersion
  return major === expected.major && minor === expected.minor
}
