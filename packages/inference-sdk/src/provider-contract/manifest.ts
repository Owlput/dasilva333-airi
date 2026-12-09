/**
 * What a provider declares about itself, readable before any of its code runs.
 *
 * Owner: the provider — a `plugins/inference-*` package — implements this; the SDK
 * and the host consume it at registration and before activation. The declaration
 * is data: a host can check requirements and refuse an incompatible contract
 * without spawning a worker or allocating VRAM.
 *
 * What the provider can *offer* is not here: models, voices and languages change
 * with a service and a credential, so a caller pulls them (`catalog` in `./stream`)
 * instead of reading them from a registration.
 *
 * The unit is one input→output capability, not a vendor and not a release: an
 * implementation that answers text and one that answers audio are two
 * registrations, while `gpt-5.1` and `gpt-5.2` are one implementation registered
 * twice. Where a call goes — endpoint, credential, the fields a given service
 * wants — is configuration; `id` names the capability.
 */

import type { Determinism, Modality, ProviderKind, Residency, Shape, Statefulness } from './taxonomy'

/**
 * Stable provider identity. Open by design: the SDK enumerates no providers and maps
 * no worker scripts — each provider spawns its own entry — so `id` is the only
 * name that crosses the seam.
 */
export type InferenceProviderId = string

/** The contract revision; only `major` and `minor` decide compatibility. */
export interface InferenceProviderContractVersion {
  major: number
  minor: number
  patch: number
}

/** The revision this package defines; a provider declaring another minor is refused before activation. */
export const INFERENCE_PROVIDER_CONTRACT_VERSION: InferenceProviderContractVersion = { major: 0, minor: 1, patch: 0 }

/** What must exist in the runtime before the provider can be activated. */
export interface InferenceProviderRequirements {
  /** Needs a WebGPU adapter (and, for fp16 kernels, `shader-f16`). */
  webgpu?: boolean
  /** Needs WebAssembly. */
  wasm?: boolean
  /** Needs OPFS for its weights. */
  opfs?: boolean
  /** Spawns a worker; false only for a main-thread provider. */
  worker?: boolean
  /** Rough persistent-storage appetite, for the host's quota UI. */
  storageHintBytes?: number
}

/**
 * What a provider presents to the host to announce its presence.
 *
 * Every field is required: a provider that cannot say what it is cannot be
 * resolved by capability, and a host that has to guess would discover the guess
 * was wrong at the first call. Nothing here is about *where* the provider runs —
 * no worker path, no service URL — because the provider owns that binding itself.
 */
export interface InferenceProviderManifest<K extends ProviderKind = ProviderKind> {
  readonly id: InferenceProviderId
  /** What the provider does with information; decides which interface it must implement. */
  readonly kind: K
  /** Human-facing name for settings and pickers. */
  readonly name: string
  readonly providerVersion: string
  /** Contract revision this provider was built against. */
  readonly contractVersion: InferenceProviderContractVersion
  /** The representations it reads; a multimodal provider names several. */
  readonly reads: ReadonlyArray<Modality>
  /** The representation it writes; a provider produces one. */
  readonly writes: Modality
  readonly shape: Shape
  readonly residency: Residency
  readonly determinism: Determinism
  readonly statefulness: Statefulness
  readonly requirements: InferenceProviderRequirements
}

/** A manifest whose provider converts with fidelity. */
export type ConvertManifest = InferenceProviderManifest<'convert'>
/** A manifest whose provider generates with creativity. */
export type GenerateManifest = InferenceProviderManifest<'generate'>
/** A manifest whose provider picks one outcome from a bounded set. */
export type DecideManifest = InferenceProviderManifest<'decide'>
/** A manifest whose provider reads a signal over time. */
export type MeasureManifest = InferenceProviderManifest<'measure'>

/**
 * Refuse a manifest built against another contract, before any code runs.
 *
 * Same rule as the model-driver contract: `0.x` minors are incompatible, so an
 * provider and a host that disagree refuse instead of discovering it at the first
 * call.
 */
export function isCompatibleProviderManifest(
  manifest: InferenceProviderManifest,
  expected: InferenceProviderContractVersion = INFERENCE_PROVIDER_CONTRACT_VERSION,
): boolean {
  const { major, minor } = manifest.contractVersion
  return major === expected.major && minor === expected.minor
}
