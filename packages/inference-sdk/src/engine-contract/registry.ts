/**
 * The engine directory: engines register themselves, the application resolves
 * them by capability.
 *
 * The SDK owns *what an engine is* (`./manifest`, `./stream`). It must not
 * own *which engines exist*: those live in `plugins/inference-*`, and this
 * package cannot import them without inverting the dependency. So the host
 * application registers each engine once, at the same binding site that already
 * owns the worker URLs, and everything above it — providers, preload, residency,
 * settings — asks this module instead of importing a plugin's singleton.
 *
 * Registration is data only. It stores a manifest and a loader; the SDK never
 * caches an instance, never spawns a worker and never allocates VRAM here. The
 * loader is the engine's own memoized getter, so instance lifetime stays with
 * whoever owns the engine.
 */

import type { InferenceEngineManifest } from './manifest'
import type { EngineRuntime, InferenceEngine } from './stream'
import type { EngineKind, Modality } from './taxonomy'

import { isCompatibleEngineManifest } from './manifest'

/**
 * Resolve the engine instance.
 *
 * Async because most engines hand back a promise (`getKokoroEngine()` and the
 * other `async` getters), but a synchronous engine is free to return directly.
 * Called on every {@link resolveEngine}; the engine owns memoization because it
 * also owns lifetime.
 */
export type EngineLoader = () => EngineRuntime | Promise<EngineRuntime>

/** One engine, as the host application presents it to the SDK. */
export interface EngineRegistration {
  /** Immutable declaration; its `id` is the lookup key. */
  manifest: InferenceEngineManifest
  load: EngineLoader
}

/**
 * What the host can actually do on this device.
 *
 * Absent means "unknown", not "unavailable": an engine is excluded only when its
 * requirement is explicitly `false`, so a caller that has not probed WebGPU still
 * sees the full list rather than an empty one.
 */
export interface EngineCapabilities {
  webgpu?: boolean
  wasm?: boolean
  opfs?: boolean
}

/**
 * A capability question, not an engine name.
 *
 * Every supplied axis must match. `reads` is a coverage check (the engine must
 * read *all* of the listed modalities), because a multimodal engine satisfies a
 * single-modality request and the reverse is not true.
 */
export interface EngineQuery {
  kind?: EngineKind
  reads?: ReadonlyArray<InferenceEngineManifest['reads'][number]>
  writes?: InferenceEngineManifest['writes']
  shape?: InferenceEngineManifest['shape']
  residency?: InferenceEngineManifest['residency']
  determinism?: InferenceEngineManifest['determinism']
  statefulness?: InferenceEngineManifest['statefulness']
  /** Drop engines whose declared requirements this device cannot meet. */
  capabilities?: EngineCapabilities
}

const registrations = new Map<string, EngineRegistration>()

/**
 * Register one engine.
 *
 * Re-registering the same id with the same kind replaces the entry: a module
 * that re-evaluates (Vite HMR, a test importing the binding twice) must not fail,
 * and the previous loader is stale by definition. A repeated id with a *different
 * kind* is a genuine identity conflict, so it is refused rather than silently
 * shadowed.
 */
export function registerEngine(registration: EngineRegistration): void {
  const { manifest } = registration

  if (!manifest.id)
    throw new Error('[inference-sdk] An engine registration needs a manifest id.')

  if (!isCompatibleEngineManifest(manifest)) {
    throw new Error(
      `[inference-sdk] Engine "${manifest.id}" was built against contract `
      + `${manifest.contractVersion.major}.${manifest.contractVersion.minor} and this SDK speaks another revision. `
      + 'Refusing to register it: the mismatch would surface at the first call instead.',
    )
  }

  const existing = registrations.get(manifest.id)
  if (existing && existing.manifest.kind !== manifest.kind) {
    throw new Error(
      `[inference-sdk] Engine "${manifest.id}" is already registered as a "${existing.manifest.kind}" engine `
      + `and cannot also be a "${manifest.kind}" one. Two engines are claiming one id.`,
    )
  }

  registrations.set(manifest.id, registration)
}

/** Register several engines in one call; the host application's binding site uses this. */
export function registerEngines(registrationsToAdd: ReadonlyArray<EngineRegistration>): void {
  for (const registration of registrationsToAdd)
    registerEngine(registration)
}

/** Every registered engine, in registration order. */
export function listEngineManifests(): InferenceEngineManifest[] {
  return [...registrations.values()].map(registration => registration.manifest)
}

/**
 * Registered engines matching a capability question.
 *
 * This is how a caller asks "what can read text and write audio?" without naming
 * Kokoro, and how a settings surface enumerates local engines without importing
 * every plugin.
 */
export function findEngineManifests(query: EngineQuery = {}): InferenceEngineManifest[] {
  return listEngineManifests().filter(manifest => matchesQuery(manifest, query))
}

/** One engine's declaration, or `undefined` when nothing registered that id. */
export function getEngineManifest(id: string): InferenceEngineManifest | undefined {
  return registrations.get(id)?.manifest
}

/**
 * Resolve every engine matching a capability question, as an iterator you can read.
 *
 * `writes` is the type parameter, so the caller's own literal decides the value
 * type: `findEngines({ writes: 'audio' })` answers `InferenceEngine<'audio'>[]`,
 * whose `invoke` yields `AudioClip`. Nothing in the signature names an engine.
 *
 * Resolving constructs the client and never a worker: an engine spawns on its
 * first call. Neither the instance nor the result is cached.
 */
export async function findEngines<W extends Modality>(
  query: EngineQuery & { writes: W },
): Promise<InferenceEngine<W>[]> {
  const resolved = await Promise.all(
    findEngineManifests(query).map(manifest => resolveEngine(manifest.id)),
  )

  // The query matched every engine on `writes`, so each of these answers that
  // modality. The registry stores engines erased; this cast is the one place the
  // matched guarantee is re-attached to the type.
  return resolved as unknown as InferenceEngine<W>[]
}

/** Whether an id is registered, without loading it. */
export function hasEngine(id: string): boolean {
  return registrations.has(id)
}

/**
 * Resolve an engine by id.
 *
 * Answers the erased `EngineRuntime`, because the id alone does not say what the
 * engine reads or writes: a caller that needs the value type either asks
 * `findEngines({ writes })` or holds the engine's own interface. A missing id and
 * a loader that returns a different engine are both programming errors at the
 * binding site, so they throw instead of resolving to `undefined`.
 */
export async function resolveEngine(id: string): Promise<EngineRuntime> {
  const registration = registrations.get(id)
  if (!registration) {
    throw new Error(
      `[inference-sdk] No engine is registered as "${id}". `
      + 'Register it where the application binds the SDK (`libs/inference/engines.ts`) before resolving it.',
    )
  }

  const engine = await registration.load()
  if (engine.manifest.id !== id) {
    throw new Error(
      `[inference-sdk] Engine "${id}" resolved to a "${engine.manifest.id}" engine. `
      + 'The registration loader returned the wrong instance.',
    )
  }
  return engine
}

/**
 * Drop every registration.
 *
 * Only for tests and for a binding module that has to start from a clean slate;
 * production code registers once at startup and never resets.
 */
export function resetEngineRegistry(): void {
  registrations.clear()
}

function matchesQuery(manifest: InferenceEngineManifest, query: EngineQuery): boolean {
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

/** The requirements an engine may declare; the axes a capability check can exclude on. */
const CAPABILITY_AXES = ['webgpu', 'wasm', 'opfs'] as const

function meetsCapabilities(
  manifest: InferenceEngineManifest,
  capabilities: EngineCapabilities,
): boolean {
  const required = manifest.requirements
  // Only an explicit `false` excludes. Unknown stays eligible, so an unprobed
  // host lists every engine rather than none.
  const unmet = CAPABILITY_AXES.some(
    axis => required[axis] === true && capabilities[axis] === false,
  )
  return !unmet
}
