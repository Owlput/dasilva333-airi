import type { ManifestV1, PluginRuntime } from '@proj-airi/plugin-protocol/types'

import type { PluginDependencyValues } from './hooks'
import type { PluginModuleLoader } from './module-loader'
import type { PluginPackage, PluginPackageModule } from './package'
import type { Logger, PluginCategory, RegistryRecord, RegistryStateType } from './registry'

import { manifestV1Schema, PLUGIN_API_VERSION } from '@proj-airi/plugin-protocol/types'
import { safeParse } from 'valibot'

import { createHookStore } from './hooks'
import { createPluginModuleLoader } from './module-loader'
import { createPolicy } from './policy'
import { createRegistry, FaultKind as Fault, noopLogger, RegistryState as State } from './registry'

/**
 * §5 — Loading. The host accepts sources, SDK hooks, and a policy; discovery
 * collects records and NEVER executes plugin code; loading respects the
 * policy — the policy sits ahead of the bytes (§5.2). A loaded entrypoint is
 * handed to every registered SDK hook its manifest declares; the core stores
 * and routes, never interprets (§3).
 *
 * Platform-agnostic core: no `node:` imports (§5.5). A source only locates
 * packages; the shared module loader owns import mechanics (§5.1).
 */

export interface PluginSource {
  id: string
  category: PluginCategory
  /** Enumerate package candidates only: no manifest validation, entry selection or imports. */
  discover: () => Promise<PluginPackage[]>
  /** §7.2 — disappearance probe, called by the host (not by discovery). */
  probe?: (record: RegistryRecord) => Promise<boolean>
}

export interface LoadResult {
  address: string
  namespace: unknown
  alreadyLoaded?: boolean
}

export interface CreateHostOptions {
  registry?: ReturnType<typeof createRegistry>
  policy?: ReturnType<typeof createPolicy>
  hooks?: ReturnType<typeof createHookStore>
  log?: Logger
  /** §5.1 — executes whatever a package's module locator names; injectable for tests. */
  moduleLoader?: PluginModuleLoader
  /** Host values available for injection by manifest-declared dependency names. */
  dependencies?: PluginDependencyValues
  /**
   * §5.2 / §7.5 — the platform's byte-acquisition guard around the record's
   * module locator. Exceeding it faults the record (distinct from an SDK-declared
   * hook guard, which is per-SDK status only).
   */
  byteTimeoutMs?: number
}

export function createPluginHost({
  registry = createRegistry(),
  policy = createPolicy(),
  hooks: providedHooks,
  log = noopLogger,
  moduleLoader = createPluginModuleLoader(),
  byteTimeoutMs = 0,
  dependencies,
}: CreateHostOptions = {}) {
  const hooks = providedHooks ?? createHookStore({ registry, log, dependencies })
  const sources: PluginSource[] = []
  // recordKey -> namespace. §7.2: re-enable of the SAME record re-hands the
  // SAME cached namespace (§8.3 hot reload, §7.2 re-enable). Keyed by record,
  // not by id/name — names repeat and addresses can collide (§4.5).
  const cachedNamespaces = new Map<string, unknown>()
  const invalidatedRecords = new Set<string>()

  function addSource(source: PluginSource): PluginSource {
    if (typeof source?.discover !== 'function') {
      throw new TypeError('A source must implement discover()')
    }
    sources.push(source)
    return source
  }

  /**
   * §5.3 — discovery collects records from ALL sources; the scan is
   * re-requestable and on-demand. Manifests only: no entry byte is imported
   * here (§5.2, §6 declaration law — discovery never executes plugin code).
   */
  async function discover(): Promise<Array<RegistryRecord>> {
    const collected: Array<{ source: PluginSource, raw: PluginPackage }> = []
    for (const source of sources) {
      const rawRecords = await source.discover()
      for (const raw of rawRecords) {
        collected.push({ source, raw })
      }
    }
    for (const { source, raw } of collected) {
      registerRecord(source, raw)
    }
    markAddressCollisions()
    return registry.view()
  }

  function resolveEntryUrl(manifest: unknown, module: PluginPackageModule | null): string | null {
    if (!module || module.kind !== 'url' || validateManifestGrammar(manifest).status !== 'ok') {
      return null
    }
    const entrypoint = resolveEntrypointPath(manifest, module.runtime)
    if (!entrypoint) {
      return null
    }
    try {
      return module.resolveEntry(entrypoint)
    }
    catch {
      return null
    }
  }

  function registerRecord(source: PluginSource, raw: PluginPackage): RegistryRecord {
    const validation = validateManifestGrammar(raw.manifest)
    const manifest = raw.manifest as Record<string, unknown> | null
    const id = typeof manifest?.id === 'string' && manifest.id.length > 0
      ? manifest.id
      : null
    const name = typeof manifest?.name === 'string' && manifest.name.length > 0
      ? manifest.name
      : (raw.path ?? '(unreadable)')
    const address = id ?? raw.path ?? `${source.id}:${name}`
    const recordKey = `${source.id}:${raw.path ?? address}`

    const existing = registry.get(recordKey)
    if (existing) {
      if (existing.faultKind !== Fault.Terminal) {
        // Rescan of an unchanged record: refresh the manifest and validation
        // (a fixed grammar lifts `invalid` on the next pass, §4.5), keep the
        // state otherwise. Identity is re-derived: re-iding a colliding
        // manifest is exactly how the user fixes §4.5, and it must clear.
        const repaired = existing.state === State.Invalid
          && !invalidatedRecords.has(recordKey)
          && validation.status === 'ok'
        existing.address = address
        existing.manifest = (raw.manifest as ManifestV1 | null) ?? existing.manifest
        existing.validation = validation
        existing.module = raw.module ?? existing.module
        existing.entryUrl = resolveEntryUrl(existing.manifest, existing.module)
        if (repaired) {
          applyInitialState(existing, validation)
        }
        return existing
      }
      // §7.2 — a record discarded by terminal removal fault is GONE; its path
      // may even be identical (the folder came back). This is a FRESH
      // discovery with category defaults.
      registry.remove(recordKey)
    }

    const record = registry.add({
      recordKey,
      address,
      name,
      category: source.category,
      sourceId: source.id,
      path: raw.path ?? null,
      manifest: (raw.manifest as ManifestV1 | null) ?? null,
      module: raw.module ?? null,
      entryUrl: null,
      validation,
      state: State.Discovered,
      faultKind: null,
      sdkStatuses: {},
      updatedAt: Date.now(),
    })
    record.entryUrl = resolveEntryUrl(record.manifest, record.module)
    // §4.5 — the `known` stamp happens after collision detection
    // (markAddressCollisions): a quarantined address gets NO policy entry at
    // all, not even the seen-before marker.
    applyInitialState(record, validation)
    return record
  }

  function applyInitialState(record: RegistryRecord, validation: { status: 'ok' | 'invalid', reasons: string[] }): void {
    if (validation.status === 'invalid') {
      // §4.2 — grammar failure of any kind (unknown `apiVersion` included —
      // `incompatible` is not a state) is listed as `invalid`, never dropped,
      // never loadable, regardless of enablement.
      registry.setState(record.recordKey, State.Invalid, validation.reasons.join('; '))
      return
    }
    // §7.1 — the category default (or persisted enablement) decides
    // enabled vs disabled at discovery; loading still waits for policy + ask.
    registry.setState(
      record.recordKey,
      policy.isAllowed(record.address, record.category)
        ? State.Enabled
        : State.Disabled,
      'policy applied',
    )
  }

  /**
   * §4.5 — address collisions: two records resolving to the same address are
   * both `invalid`, listed and nowhere else; the condition clears only when
   * the user fixes the sources and rescans, never automatically.
   */
  function markAddressCollisions(): void {
    const grouped = new Map<string, Array<RegistryRecord>>()
    for (const record of registry.view()) {
      const group = grouped.get(record.address) ?? []
      group.push(record)
      grouped.set(record.address, group)
    }
    for (const [address, group] of grouped) {
      if (group.length < 2) {
        // §7.1 seen-before marker: stamped only for addresses that are not
        // quarantined by this scan (§4.5 — a collision lives nowhere else).
        void policy.noteKnown(address)
        continue
      }
      for (const record of group) {
        invalidatedRecords.add(record.recordKey)
        registry.setState(
          record.recordKey,
          State.Invalid,
          `address collision: ${group.length} records resolve to "${address}" (§4.5)`,
        )
      }
    }
    // Collisions that the user resolved (one record removed or re-ided) are
    // recomputed away by the pass above; re-validate the survivors.
    for (const [, group] of grouped) {
      if (group.length === 1) {
        const record = group[0]!
        if (record.state === State.Invalid && invalidatedRecords.has(record.recordKey)) {
          invalidatedRecords.delete(record.recordKey)
          applyInitialState(record, record.validation)
        }
      }
    }
  }

  function findRecord(address: string): RegistryRecord | undefined {
    // §4.5: distinct records stay distinctly addressable; an ambiguous
    // (collided) address resolves to the collision-invalid records, and every
    // load/hand-off path refuses `invalid` regardless.
    return registry.recordsAtAddress(address)[0]
  }

  /**
   * §5.2 + §7.4 — policy-gated load with the developer override. The override
   * bypasses enablement only; invalid records — grammar failures and address
   * collisions — are never loadable. Boot-time and automatic loading never
   * bypass the enablement list.
   */
  async function load(address: string, { override = false, fresh = false, reason = null }: { override?: boolean, fresh?: boolean, reason?: string | null } = {}): Promise<LoadResult> {
    const entry = findRecord(address)
    if (!entry) {
      throw new Error(`No discovered record at address "${address}"`)
    }
    if (entry.state === State.Invalid) {
      // §4.2 / §4.5 / §7.4 — bytes never load, the Load override never
      // bypasses invalidity.
      throw new Error(`Record "${address}" is invalid (${entry.validation.reasons.join('; ') || entry.state}); bytes never load (§4.2)`)
    }
    if (sdkKeysOf(entry).some(key => hooks.isCollided(key))) {
      // §5.2 — a colliding hook key disables declaring plugins with NO
      // partial hand-off; loading bytes would be pointless.
      throw new Error(`Wiring fault: duplicate SDK-hook key for "${address}"; no partial hand-off (§5.2)`)
    }
    if (entry.state === State.Loaded && cachedNamespaces.has(entry.recordKey)) {
      return {
        address,
        namespace: cachedNamespaces.get(entry.recordKey),
        alreadyLoaded: true,
      }
    }
    if (entry.category === 'bridge') {
      throw new Error(`Bridge records hand off at session establishment, not module load (§5.4). Use the hub path for "${address}".`)
    }
    if (!override && !policy.isAllowed(address, entry.category)) {
      // §5.2 — the policy sits ahead of the bytes. Disabled: never load.
      throw new Error(`Plugin "${address}" is disabled; bytes not loaded (§7.1). Load override is the only bypass (§7.4).`)
    }

    try {
      // §2 goal 1 / §5.2 — error containment: the module load is guarded and
      // timed; a hanging acquisition faults THIS record (§7.5), never the host.
      const namespace = await withTimeout(moduleLoader.load({
        module: entry.module,
        entryUrl: entry.entryUrl,
        path: entry.path,
        fresh,
      }), byteTimeoutMs, `byte acquisition timed out after ${byteTimeoutMs}ms (§5.2)`)
      cachedNamespaces.set(entry.recordKey, namespace)

      // §5.2 — hand-off to EVERY registered hook the manifest declares.
      // Order not guaranteed; partial coverage is the plugin's choice.
      for (const key of sdkKeysOf(entry)) {
        await hooks.handoff({
          key,
          record: entry,
          payload: namespace,
          category: 'in-process',
          reason,
        })
      }

      registry.setState(entry.recordKey, State.Loaded, 'entrypoint handed off')
      return { address, namespace }
    }
    catch (error) {
      // §7.5 — crash / byte-acquisition timeout => faulted (runtime). Persisted
      // enablement untouched; no automatic crash-loop retry.
      registry.setState(entry.recordKey, State.Faulted, {
        faultKind: Fault.Runtime,
        detail: String((error as Error)?.message ?? error),
      })
      throw error
    }
  }

  /**
   * §5.4 — "a demand-loaded plugin with no surface asking for it does not
   * run": ensureLoaded is the ask; it never bypasses enablement.
   */
  async function ensureLoaded(address: string): Promise<unknown | null> {
    const entry = findRecord(address)
    if (!entry || entry.state === State.Invalid) {
      return null
    }
    if (entry.state === State.Faulted && !cachedNamespaces.has(entry.recordKey)) {
      // §5.6 / §7.5 — faulted retries only on explicit ask, never automatically.
      return null
    }
    if (!policy.isAllowed(address, entry.category)) {
      return null
    }
    if (entry.state === State.Loaded && cachedNamespaces.has(entry.recordKey)) {
      return cachedNamespaces.get(entry.recordKey)
    }
    return (await load(address)).namespace
  }

  /**
   * §5.4 — by default NO plugin module bytes load at boot; only enabled +
   * boot opt-in in-process plugins. Manifests are discovery data and may
   * fetch; the guarantee is user awareness and control, not prohibition.
   */
  async function boot(): Promise<string[]> {
    const loadedAtBoot: string[] = []
    for (const entry of registry.view()) {
      if (entry.category === 'bridge' || entry.state === State.Invalid) {
        continue // bridges have no module bytes to boot-load (§5.4)
      }
      if (policy.wantsBootLoad(entry.address, entry.category)) {
        try {
          await load(entry.address)
          loadedAtBoot.push(entry.address)
        }
        catch (error) {
          log.warn('boot load failed', {
            address: entry.address,
            error: String((error as Error)?.message ?? error),
          })
        }
      }
    }
    return loadedAtBoot
  }

  /**
   * §7.2 — live toggle. Enabling a record that was loaded before re-hands the
   * SAME cached module namespace to the declared hooks, addressed by record
   * identity (§4.5). Colliding or invalid addresses cannot be enabled at all
   * (§4.5 — "neither may be enabled until the user fixes the collision").
   */
  async function enable(address: string): Promise<void> {
    const records = registry.recordsAtAddress(address)
    if (records.length > 1) {
      throw new Error(`"${address}" is an address collision; neither record may be enabled until it is resolved (§4.5)`)
    }
    const entry = records[0]
    if (!entry) {
      // Enablement is an address-scoped permission that may be granted before
      // a record exists — e.g. an enabled bridge is handed off at connect (§6).
      // Persist the permission; discovery will apply it.
      await policy.setEnabled(address, true)
      return
    }
    if (entry.state === State.Invalid) {
      throw new Error(`"${address}" is invalid; an invalid record is not enable-able (§4.2, §4.5)`)
    }
    await policy.setEnabled(address, true)
    if (entry.category === 'bridge') {
      return // bridge hand-off is the hub's path (§9.2 step 3)
    }
    registry.setState(entry.recordKey, State.Enabled, 'user enabled')
    if (cachedNamespaces.has(entry.recordKey)) {
      // Re-enable re-hands the same cached namespace (no fresh import).
      const namespace = cachedNamespaces.get(entry.recordKey)
      for (const key of sdkKeysOf(entry)) {
        await hooks.handoff({
          key,
          record: registry.get(entry.recordKey)!,
          payload: namespace,
          category: 'in-process',
          reason: 're-enable',
        })
      }
      registry.setState(entry.recordKey, State.Loaded, 're-handed cached namespace')
    }
  }

  async function disable(address: string): Promise<void> {
    const entry = findRecord(address)
    if (!entry) {
      throw new Error(`Cannot disable undiscovered record "${address}"`)
    }
    await policy.setEnabled(address, false)
    if (entry.category === 'bridge') {
      // The hub owns bridge disable semantics (§7.2: delivery cut is external
      // and the socket may stay open). Platform dispatches to it — hub pass.
      return
    }
    if (entry.state === State.Loaded || entry.state === State.HandedOff) {
      // §7.2 — the host notifies the declared SDKs; resident code cannot be
      // cut externally and no inertness is promised (namespace stays cached).
      await hooks.notifyDisable({ record: entry, category: 'in-process', reason: 'user-disabled' })
    }
    if (entry.state !== State.Invalid) {
      registry.setState(entry.recordKey, State.Disabled, 'user disabled')
    }
  }

  /**
   * §8.3 — developer-tools session reload. The platform only re-runs ITS
   * half of the contract: disable notification with reason `reload`, then
   * hand-off. Refresh semantics are plugin/SDK-defined — the hooks see reason
   * 'reload' on both notifications and may keep warm state, exactly as they
   * own the vocabulary. Default mode is HOT: the same cached namespace is
   * re-handed, no byte re-acquisition. `{ reimport: true }` asks the source
   * to re-acquire bytes with the module cache busted, so the entry
   * re-executes. Reload never mutates enablement and applies only to a live
   * session.
   */
  async function reload(address: string, { reimport = false }: { reimport?: boolean } = {}): Promise<{ address: string, namespace: unknown, mode: 'hot' | 'reimport' }> {
    const entry = findRecord(address)
    if (!entry) {
      throw new Error(`No discovered record at address "${address}"`)
    }
    if (entry.category === 'bridge') {
      throw new Error(`"${address}" is a bridge: its reload is the reconnect — the connection is its own ask (§6, §8.3)`)
    }
    if (entry.state !== State.Loaded && entry.state !== State.HandedOff) {
      throw new Error(`Reload applies to a live session; "${address}" is ${entry.state} (§8.3)`)
    }

    await hooks.notifyDisable({ record: entry, category: 'in-process', reason: 'reload' })
    registry.setState(entry.recordKey, State.Enabled, reimport ? 'reload: re-acquiring bytes' : 'reload: hot refresh')

    if (!reimport && cachedNamespaces.has(entry.recordKey)) {
      const namespace = cachedNamespaces.get(entry.recordKey)
      for (const key of sdkKeysOf(entry)) {
        await hooks.handoff({
          key,
          record: registry.get(entry.recordKey)!,
          payload: namespace,
          category: 'in-process',
          reason: 'reload',
        })
      }
      registry.setState(entry.recordKey, State.Loaded, 'reload: re-handed cached namespace')
      return { address, namespace, mode: 'hot' }
    }

    // Reimport can fail: the record then faults per §7.5 and the previously
    // live session is gone (§8.3 — destructive by design). The teardown rides
    // the contract's own machinery: `reload-failed` carries no pinned
    // semantics, so it behaves as a plain disable (§7.2) and every declared
    // SDK releases its session.
    cachedNamespaces.delete(entry.recordKey)
    try {
      const result = await load(address, { override: true, fresh: true, reason: 'reload' })
      return { address, namespace: result.namespace, mode: 'reimport' }
    }
    catch (error) {
      await hooks.notifyDisable({ record: registry.get(entry.recordKey) ?? entry, category: 'in-process', reason: 'reload-failed' })
      throw error
    }
  }

  /**
   * §5.2 — duplicate SDK-hook key: every plugin declaring the colliding key is
   * disabled with no partial hand-off. This is runtime wiring, so persisted
   * enablement is NOT mutated; it clears when the wiring is fixed. Disable
   * notifications still reach ALL hooks under the colliding key (§5.2).
   */
  async function applyWiringFault(key: string): Promise<void> {
    for (const entry of registry.view()) {
      if (!sdkKeysOf(entry).includes(key)) {
        continue
      }
      if (entry.state === State.Loaded || entry.state === State.HandedOff) {
        await hooks.notifyDisable({
          record: entry,
          category: entry.category === 'bridge'
            ? 'bridge'
            : 'in-process',
          reason: 'wiring-fault',
        })
      }
      registry.setState(entry.recordKey, State.Faulted, { faultKind: Fault.Wiring, detail: `duplicate SDK-hook key "${key}"` })
    }
  }

  /**
   * §7.5 — recovery is "fix the registration", not user re-enable: records
   * fall back to their policy state; loading happens on the next explicit ask.
   */
  function clearWiringFault(key: string): void {
    for (const entry of registry.view()) {
      if (entry.faultKind !== Fault.Wiring || !sdkKeysOf(entry).includes(key)) {
        continue
      }
      const state: RegistryStateType = policy.isAllowed(entry.address, entry.category)
        ? State.Enabled
        : State.Disabled
      registry.setState(entry.recordKey, state, 'wiring fixed')
    }
  }

  /**
   * §7.2 — if a running plugin's source disappears: terminal fault, dispose
   * the session, notify the declared SDKs, inform the user (the registry
   * event is the user-facing signal); no restart restores it and the
   * persisted entry is DISCARDED (the one documented non-user removal).
   */
  async function checkSources(): Promise<string[]> {
    const removed: string[] = []
    for (const source of sources) {
      if (typeof source.probe !== 'function') {
        continue
      }
      for (const entry of registry.view()) {
        if (entry.sourceId !== source.id || entry.faultKind === Fault.Terminal) {
          continue
        }
        const alive = await source.probe(entry)
        if (alive) {
          continue
        }
        if (entry.state === State.Loaded || entry.state === State.HandedOff) {
          await hooks.notifyDisable({ record: entry, category: 'in-process', reason: 'source-removed' })
        }
        // Fresh discovery on reappearance must import fresh bytes, not a
        // cached namespace (§7.2: no action can restore the previous state).
        cachedNamespaces.delete(entry.recordKey)
        registry.setState(entry.recordKey, State.Faulted, { faultKind: Fault.Terminal, detail: 'plugin source disappeared' })
        await policy.forget(entry.address)
        removed.push(entry.address)
      }
    }
    return removed
  }

  function cachedNamespace(address: string): unknown | undefined {
    const entry = findRecord(address)
    return entry
      ? cachedNamespaces.get(entry.recordKey)
      : undefined
  }

  return {
    addSource,
    discover,
    load,
    reload,
    ensureLoaded,
    boot,
    enable,
    disable,
    applyWiringFault,
    clearWiringFault,
    checkSources,
    cachedNamespace,
    findRecord,
    registry,
    policy,
    hooks,
  }
}

export type PluginHost = ReturnType<typeof createPluginHost>

/** §4.1: the declared SDK keys of a record — empty when the manifest is unreadable. */
export function sdkKeysOf(record: { manifest?: unknown } | null | undefined): string[] {
  const keys = record?.manifest ? (record.manifest as { sdkKeys?: unknown }).sdkKeys : undefined
  return Array.isArray(keys)
    ? keys.filter((key): key is string => typeof key === 'string')
    : []
}

export { createHookStore } from './hooks'
export type { DisableInfo, HandoffInfo, SdkHook } from './hooks'
export type { PluginPackage, PluginPackageModule } from './package'
export { createPolicy } from './policy'
export type { CreatePolicyOptions, PolicyState, PolicyStore } from './policy'
export { createRegistry, FaultKind, RegistryState, SdkStatus } from './registry'
export type { CreateRegistryOptions, FaultKindType, Logger, PluginCategory, RegistryEvent, RegistryRecord, RegistrySdkStatusEvent, RegistryStateType, RegistryTransitionEvent, SdkStatusType } from './registry'

export interface GrammarValidation {
  status: 'ok' | 'invalid'
  reasons: string[]
}

/**
 * §4.1 / §4.2 — the canonical grammar check. Unknown `apiVersion` is a
 * grammar failure like any other: `incompatible` is not a platform state,
 * only the reason differs and the UI distinguishes it from the record's own
 * content (§4.2).
 */
export function validateManifestGrammar(data: unknown): GrammarValidation {
  const result = safeParse(manifestV1Schema, data)
  if (result.success) {
    return { status: 'ok', reasons: [] }
  }
  const reasons = result.issues.map(issue => issue.message)
  if (typeof data === 'object' && data !== null && 'apiVersion' in data && (data as { apiVersion?: unknown }).apiVersion !== PLUGIN_API_VERSION) {
    reasons.unshift(`apiVersion must be "${PLUGIN_API_VERSION}"`)
  }
  return { status: 'invalid', reasons }
}

/**
 * §4.1 entrypoint selection: per-runtime map, `default` fallback. Pure manifest
 * arithmetic — it lives with the grammar, not with any runtime's byte mechanics
 * (the served web lane resolves the same field, §5.3/§5.5 rule 5).
 */
export function resolveEntrypointPath(manifest: unknown, runtime: PluginRuntime): string | null {
  const entrypoints = (manifest as { entrypoints?: Record<string, unknown> } | null)?.entrypoints
  if (typeof entrypoints !== 'object' || entrypoints === null) {
    return null
  }
  for (const key of [runtime, 'default'] as const) {
    const candidate = entrypoints[key]
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate
    }
  }
  return null
}

/** §5.1 bundled category: the app enumerates its compiled-in plugins. */
export interface BundledPluginEntry {
  manifest: ManifestV1
  /** Namespace producer: the app owns import mechanics; the platform only ever calls this. */
  load: () => Promise<unknown>
}

/**
 * §5.1 — the bundled source, platform-agnostic by construction (the app supplies
 * the closures, so this is core, not a runtime file): first-party plugins
 * compiled into the host's bundle arrive as ordinary records — discovered,
 * policy-gated, handed off — with no disk format. Reimport (§8.3) cannot bust a
 * bundler's module cache: the source documents reimport as hot, and the fresh
 * handle call is still made so SDKs observe the ask.
 */
export function createBundledSource(id: string, entries: BundledPluginEntry[]): PluginSource {
  return {
    id,
    category: 'bundled',
    async discover(): Promise<PluginPackage[]> {
      return entries.map(({ manifest, load }) => ({
        // Bundled records have no manifest file: the synthetic path only seeds the record
        // key, and first-party manifests carry an id, so the ADDRESS is that id (§4.5).
        path: `bundled/${manifest.id ?? manifest.name}`,
        manifest,
        module: { kind: 'namespace', load: async () => await load() },
      }))
    },
    // Bundled plugins ship with the app and cannot disappear: no probe (§7.2).
  }
}

/** The manifest every bundled record carries: grammar-valid (§4.1), addressed by id (§4.5). */
export function bundledManifest(over: Pick<ManifestV1, 'id' | 'name' | 'sdkKeys'> & Partial<Pick<ManifestV1, 'description' | 'entrypoints' | 'dependencies'>>): ManifestV1 {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    version: '1.0.0',
    ...over,
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  if (!ms || ms <= 0) {
    return promise
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
