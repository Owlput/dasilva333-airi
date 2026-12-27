/**
 * The provider directory: providers register themselves, the application resolves
 * them by capability.
 *
 * The SDK owns *what a provider is* (`./manifest`, `./stream`). It must not
 * own *which providers exist*: those live in `plugins/inference-*`, and this
 * package cannot import them without inverting the dependency. So the host
 * application registers each provider once, at the same binding site that already
 * owns the worker URLs, and the layers above it — settings, preload, residency —
 * ask this module instead of importing a plugin's singleton.
 *
 * Registration is data only. It stores a manifest and a loader; the SDK never
 * caches an instance, never spawns a worker and never allocates VRAM here. The
 * loader is the provider's own memoized getter, so instance lifetime stays with
 * whoever owns the provider.
 */

import type { InferenceProviderManifest } from './manifest'
import type { ProviderSettingsDeclaration } from './settings'
import type { InferenceProvider, ProviderRuntime } from './stream'
import type { Modality, ProviderKind } from './taxonomy'

import { isCompatibleProviderManifest } from './manifest'

/**
 * Resolve the provider instance.
 *
 * Async because most providers hand back a promise (`getKokoroProvider()` and the
 * other `async` getters), but a synchronous provider is free to return directly.
 * Called on every {@link resolveProvider}; the provider owns memoization because it
 * also owns lifetime.
 */
export type ProviderLoader = () => ProviderRuntime | Promise<ProviderRuntime>

/** One provider, as the host application presents it to the SDK. */
export interface ProviderRegistration {
  /** Immutable declaration; its `id` is the lookup key. */
  manifest: InferenceProviderManifest
  load: ProviderLoader
  /**
   * The fields one profile of this provider may be configured with.
   *
   * Here, beside the manifest, because a settings surface must draw a form and
   * validate a value before it resolves the provider — a remote one would otherwise
   * have to be constructed before its first credential could be typed. Absent means
   * nothing to configure: one profile, `DEFAULT_PROVIDER_PROFILE_ID`, no form.
   *
   * The declaration is the form's half and the provider is the storage's: a provider
   * that registers one is expected to implement `listProfiles`, `saveProfile` and
   * `removeProfile` (`./lifecycle`). The two are separate because a host draws the
   * form before any instance exists.
   */
  settings?: ProviderSettingsDeclaration
}

/**
 * What the host can actually do on this device.
 *
 * Absent means "unknown", not "unavailable": a provider is excluded only when its
 * requirement is explicitly `false`, so a caller that has not probed WebGPU still
 * sees the full list rather than an empty one.
 */
export interface HostCapabilities {
  webgpu?: boolean
  wasm?: boolean
  opfs?: boolean
}

/**
 * A capability question, not a provider name.
 *
 * Every supplied axis must match. `reads` is a coverage check (the provider must
 * read *all* of the listed modalities), because a multimodal provider satisfies a
 * single-modality request and the reverse is not true.
 */
export interface ProviderQuery {
  kind?: ProviderKind
  reads?: ReadonlyArray<InferenceProviderManifest['reads'][number]>
  writes?: InferenceProviderManifest['writes']
  shape?: InferenceProviderManifest['shape']
  residency?: InferenceProviderManifest['residency']
  determinism?: InferenceProviderManifest['determinism']
  statefulness?: InferenceProviderManifest['statefulness']
  /** Drop providers whose declared requirements this device cannot meet. */
  capabilities?: HostCapabilities
}

const registrations = new Map<string, ProviderRegistration>()

/**
 * Register one provider.
 *
 * Re-registering the same id with the same kind replaces the entry: a module
 * that re-evaluates (Vite HMR, a test importing the binding twice) must not fail,
 * and the previous loader is stale by definition. A repeated id with a *different
 * kind* is a genuine identity conflict, so it is refused rather than silently
 * shadowed.
 */
export function registerProvider(registration: ProviderRegistration): void {
  const { manifest } = registration

  if (!manifest.id)
    throw new Error('[inference-sdk] A provider registration needs a manifest id.')

  if (!isCompatibleProviderManifest(manifest)) {
    throw new Error(
      `[inference-sdk] Provider "${manifest.id}" was built against contract `
      + `${manifest.contractVersion.major}.${manifest.contractVersion.minor} and this SDK speaks another revision. `
      + 'Refusing to register it: the mismatch would surface at the first call instead.',
    )
  }

  const existing = registrations.get(manifest.id)
  if (existing && existing.manifest.kind !== manifest.kind) {
    throw new Error(
      `[inference-sdk] Provider "${manifest.id}" is already registered as a "${existing.manifest.kind}" provider `
      + `and cannot also be a "${manifest.kind}" one. Two providers are claiming one id.`,
    )
  }

  registrations.set(manifest.id, registration)
}

/** Register several providers in one call; the host application's binding site uses this. */
export function registerProviders(registrationsToAdd: ReadonlyArray<ProviderRegistration>): void {
  for (const registration of registrationsToAdd)
    registerProvider(registration)
}

/**
 * Remove one registration, optionally only while it is still the registration a
 * caller installed. A plugin host passes the object it registered so disabling
 * an older owner cannot remove a newer replacement with the same id.
 */
export function unregisterProvider(id: string, registration?: ProviderRegistration): boolean {
  const current = registrations.get(id)
  if (!current || (registration !== undefined && current !== registration))
    return false
  return registrations.delete(id)
}

/** Every registered provider, in registration order. */
export function listProviderManifests(): InferenceProviderManifest[] {
  return [
    ...registrations.values(),
  ].map(registration => registration.manifest)
}

/**
 * Registered providers matching a capability question.
 *
 * This is how a caller asks "what can read text and write audio?" without naming
 * Kokoro, and how a settings surface enumerates local providers without importing
 * every plugin.
 */
export function findProviderManifests(query: ProviderQuery = {}): InferenceProviderManifest[] {
  return listProviderManifests().filter(manifest => matchesQuery(manifest, query))
}

/** One provider's declaration, or `undefined` when nothing registered that id. */
export function getProviderManifest(id: string): InferenceProviderManifest | undefined {
  return registrations.get(id)?.manifest
}

/**
 * The form one provider's profiles are drawn with, or `undefined` when it has nothing
 * to configure.
 *
 * Answers the declaration without resolving the provider, which is the whole point:
 * a settings surface must draw a form and validate a value before an instance exists.
 */
export function getProviderSettings(id: string): ProviderSettingsDeclaration | undefined {
  return registrations.get(id)?.settings
}

/**
 * Resolve every provider matching a capability question, as an iterator you can read.
 *
 * `writes` is the type parameter, so the caller's own literal decides the value
 * type: `findProviders({ writes: 'audio' })` answers `InferenceProvider<'audio'>[]`,
 * whose `invoke` yields `AudioClip`. Nothing in the signature names a provider.
 *
 * Resolving constructs the client and never a worker: a provider spawns on its
 * first call. Neither the instance nor the result is cached.
 */
export async function findProviders<W extends Modality>(
  query: ProviderQuery & { writes: W },
): Promise<InferenceProvider<W>[]> {
  const resolved = await Promise.all(
    findProviderManifests(query).map(manifest => resolveProvider(manifest.id)),
  )

  // The query matched every provider on `writes`, so each of these answers that
  // modality. The registry stores providers erased; this cast is the one place the
  // matched guarantee is re-attached to the type.
  return resolved as InferenceProvider<W>[]
}

/** Whether an id is registered, without loading it. */
export function hasProvider(id: string): boolean {
  return registrations.has(id)
}

/**
 * Resolve a provider by id.
 *
 * Answers the erased `ProviderRuntime`, because the id alone does not say what the
 * provider reads or writes: a caller that needs the value type either asks
 * `findProviders({ writes })` or holds the provider's own interface. A missing id and
 * a loader that returns a different provider are both programming errors at the
 * binding site, so they throw instead of resolving to `undefined`.
 */
export async function resolveProvider(id: string): Promise<ProviderRuntime> {
  const registration = registrations.get(id)
  if (!registration) {
    throw new Error(
      `[inference-sdk] No provider is registered as "${id}". `
      + 'Register it where the application binds the SDK (`libs/inference/provider-registry.ts`) before resolving it.',
    )
  }

  const provider = await registration.load()
  if (provider.manifest.id !== id) {
    throw new Error(
      `[inference-sdk] Provider "${id}" resolved to a "${provider.manifest.id}" provider. `
      + 'The registration loader returned the wrong instance.',
    )
  }
  return provider
}

/**
 * Drop every registration.
 *
 * Only for tests and for a binding module that has to start from a clean slate;
 * production code registers once at startup and never resets.
 */
export function resetProviderRegistry(): void {
  registrations.clear()
}

function matchesQuery(manifest: InferenceProviderManifest, query: ProviderQuery): boolean {
  const { kind, reads, writes, shape, residency, determinism, statefulness, capabilities } = query

  if (kind !== undefined && manifest.kind !== kind)
    return false
  if (writes !== undefined && manifest.writes !== writes)
    return false
  if (shape !== undefined && manifest.shape !== shape)
    return false
  if (residency !== undefined && manifest.residency !== residency)
    return false
  if (determinism !== undefined && manifest.determinism !== determinism)
    return false
  if (statefulness !== undefined && manifest.statefulness !== statefulness)
    return false

  if (reads && !reads.every(needed => manifest.reads.includes(needed)))
    return false

  if (capabilities && !meetsCapabilities(manifest, capabilities))
    return false

  return true
}

/** The requirements a provider may declare; the axes a capability check can exclude on. */
const CAPABILITY_AXES = ['webgpu', 'wasm', 'opfs'] as const

function meetsCapabilities(
  manifest: InferenceProviderManifest,
  capabilities: HostCapabilities,
): boolean {
  const required = manifest.requirements
  // Only an explicit `false` excludes. Unknown stays eligible, so an unprobed
  // host lists every provider rather than none.
  const unmet = CAPABILITY_AXES.some(
    axis => required[axis] === true && capabilities[axis] === false,
  )
  return !unmet
}
