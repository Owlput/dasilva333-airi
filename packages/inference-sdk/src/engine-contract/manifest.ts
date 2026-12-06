/**
 * What an engine declares about itself, readable before any of its code runs.
 *
 * Owner: the engine — a `plugins/inference-*` package — implements this; the SDK
 * and the host consume it at registration and before activation. The declaration
 * is data: a host can list models, check requirements and refuse an incompatible
 * contract without spawning a worker or allocating VRAM.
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

/** One model the engine can load, described without loading it. */
export interface EngineModelDescriptor {
  /** Engine-native id, stable across sessions and safe to persist. */
  id: string
  /** Suggested human label; the UI owns the stored value and its translation. */
  label?: string
  /** Engine-native facts (quantization, platform, context length). Opaque to the host. */
  meta?: Readonly<Record<string, unknown>>
}

/**
 * One named choice that parameterizes an engine's output: a TTS voice, a motion
 * preset, a recognition language. Naming them lets UI list choices before the
 * engine is loaded; it is an enum of inputs, not of outputs.
 */
export interface EngineSelectionDescriptor {
  /** Engine-native id, passed back verbatim to select it. */
  id: string
  /** Suggested human label; the UI owns the stored value and its translation. */
  label: string
  /** Optional grouping (language, family). */
  group?: string
}

/**
 * Everything the engine can enumerate before it is loaded.
 *
 * `models` is required, and the manifest requires this object with it: every
 * engine publishes at least one model, including the ones that ship exactly one
 * and offer no choice. Such an engine names itself — `{ id: <manifest id>,
 * label: <name> }` — instead of leaving the catalog out, so "what can this device
 * run" is answerable from manifests alone. An absent catalog used to mean "ask
 * again after `load`", and nothing ever did.
 */
export interface EngineCatalog {
  models: ReadonlyArray<EngineModelDescriptor>
  selections?: ReadonlyArray<EngineSelectionDescriptor>
}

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
 * Where the engine's worker lives: a module specifier that the host resolves.
 *
 * The engine never learns its own URL — that binding stays the app's
 * (`stage-ui/src/libs/inference/runtime.ts`), so the plugin does not depend on
 * how a given build serves its assets.
 */
export interface InferenceEngineEntry {
  worker: string
}

/**
 * What an engine presents to the host to announce its presence.
 *
 * Every field is required, `catalog` included. An engine that cannot enumerate
 * anything before loading still publishes the one model it loads; a manifest
 * with no catalog is not a state this contract can express.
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
  readonly entry: InferenceEngineEntry
  /** At least one model; required, so an engine cannot decline to say what it loads. */
  readonly catalog: EngineCatalog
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
