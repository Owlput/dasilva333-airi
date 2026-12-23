// §5 — Loading, in-process. The host accepts sources, SDK hooks, and a
// policy; discovery collects records and NEVER executes plugin code; loading
// respects the policy — the policy sits ahead of the bytes (§5.2). A loaded
// entrypoint is handed to every registered SDK hook its manifest declares;
// the core stores and routes, never interprets (§3).
//
// Platform-agnostic core: no `node:` imports (§5.5). Byte handles come from
// the sources; import mechanics are the source's decision (§5.1).

import { validateManifest } from './protocol'
import { FaultKinds, noopLogger, RegistryStates } from './registry'

export function createHost({ registry, policy, hooks, log = noopLogger, initTimeoutMs = 500 } = {}) {
  const sources = []
  const cachedNamespaces = new Map() // recordId -> namespace. §7.2: re-enable of the SAME record re-hands the SAME cached namespace; a conflict resolved to another record imports fresh bytes (§4.5).
  const recordByPath = new Map()

  function addSource(source) {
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
  async function discover() {
    const collected = []
    for (const source of sources) {
      const rawRecords = await source.discover()
      for (const raw of rawRecords) {
        collected.push({ source, raw })
      }
    }

    for (const { source, raw } of collected) {
      registerRecord(source, raw)
    }

    resolveConflictsAcrossSources()
    return registry.view()
  }

  function registerRecord(source, raw) {
    const validation = validateManifest(raw.manifest)
    const recordId = raw.recordId ?? `${source.id}:${raw.path ?? raw.manifest?.name ?? Math.random()}`

    const existing = registry.get(recordId)
    if (existing) {
      if (existing.faultKind !== FaultKinds.Terminal) {
        // Rescan of an unchanged record: refresh the manifest, keep the state.
        existing.manifest = raw.manifest
        return existing
      }
      // §7.2 — a record discarded by terminal removal fault is GONE; its
      // path may even be identical (the folder came back). This is a FRESH
      // discovery with category defaults.
      registry.remove(recordId)
    }

    // §7.2 — a record previously discarded by terminal removal fault is gone;
    // reappearance + rescan is a FRESH discovery with category defaults.
    const stale = registry.recordsFor(raw.manifest?.name ?? '').filter(entry => entry.faultKind === FaultKinds.Terminal)
    for (const entry of stale) {
      registry.remove(entry.recordId)
    }

    const entry = registry.add({
      recordId,
      name: raw.manifest?.name ?? raw.path ?? '(unreadable)',
      category: source.category,
      sourceId: source.id,
      path: raw.path ?? null,
      manifest: raw.manifest,
      byteHandle: raw.byteHandle ?? null,
      validation: { status: validation.status, reasons: validation.reasons },
      state: RegistryStates.Discovered,
      conflictWith: [],
      updatedAt: Date.now(),
    })
    recordByPath.set(recordId, entry)
    policy.noteKnown(entry.name, { path: entry.path ?? null, category: entry.category })

    applyInitialState(entry, validation)
    return entry
  }

  function applyInitialState(entry, validation) {
    if (validation.status === 'incompatible') {
      // §4.2 — listed, never dropped; bytes never load regardless of
      // enablement (enablement does not override version rejection).
      registry.setState(entry.recordId, RegistryStates.Incompatible, validation.reasons.join('; '))
      return
    }
    if (validation.status === 'invalid') {
      // §4.2 — empty sdkKeys etc.: listed, not dropped. NOTE (trial finding):
      // §5.6 lists no `invalid` lifecycle state, and `faulted` means runtime
      // or wiring failure — an invalid manifest is neither. It stays
      // `discovered` with validation.status = 'invalid' and is never loadable.
      entry.invalid = true
      registry.setState(entry.recordId, RegistryStates.Discovered, validation.reasons.join('; '))
      return
    }
    // §7.1 — the category default (or persisted enablement) decides
    // enabled vs disabled at discovery; loading still waits for policy + ask.
    registry.setState(entry.recordId, policy.isAllowed(entry.name, entry.category)
      ? RegistryStates.Enabled
      : RegistryStates.Disabled, 'policy applied')
  }

  /** §4.5 — identity: at most one record per name is ever loaded. */
  function resolveConflictsAcrossSources() {
    const names = new Set(registry.view().map(entry => entry.name))
    for (const name of names) {
      const entries = registry.recordsFor(name)
      if (entries.length < 2) {
        continue
      }
      const incumbent = entries.find(entry => entry.state === RegistryStates.Loaded || entry.state === RegistryStates.HandedOff)
      if (incumbent) {
        // Loaded incumbent + conflicting newcomer: incumbent keeps running.
        for (const entry of entries) {
          if (entry.recordId !== incumbent.recordId && entry.state !== RegistryStates.Conflict) {
            registry.markConflict([entry.recordId], `name "${name}" already loaded from another record`)
          }
        }
        continue
      }
      const loadable = entries.filter(entry => entry.state !== RegistryStates.Conflict && !entry.invalid && entry.validation?.status === 'ok')
      if (loadable.length >= 2) {
        // Neither loaded: both marked conflict; neither auto-loads.
        registry.markConflict(loadable.map(entry => entry.recordId), `conflicting records for name "${name}"`)
      }
      else if (loadable.length === 1) {
        policy.reconcileConflicts(name)
      }
    }
  }

  function findLoadableRecord(name, { prefer = 'selected' } = {}) {
    const entries = registry.recordsFor(name)
    if (entries.length === 0) {
      return undefined
    }
    const usable = entries.filter(entry => entry.state !== RegistryStates.Conflict)
    const selected = usable.find(entry => entry.recordId === policy.selectedRecordId(name))
    const live = usable.find(entry => entry.state === RegistryStates.Loaded || entry.state === RegistryStates.HandedOff)
    if (prefer === 'live') {
      return live ?? selected ?? usable[0]
    }
    return selected ?? live ?? usable[0]
  }

  /**
   * §5.2 + §7.4 — policy-gated load with the developer override. The override
   * bypasses enablement only: never the conflict rule, never version
   * rejection. Boot-time and automatic loading never bypass enablement.
   */
  async function load(name, { override = false, fresh = false, reason = null } = {}) {
    const entry = findLoadableRecord(name)
    if (!entry) {
      if (registry.recordsFor(name).length > 0) {
        throw new Error(`Plugin "${name}" is in conflict; resolve via enablement (§4.5). Override never bypasses the conflict rule.`)
      }
      throw new Error(`No discovered record for plugin "${name}"`)
    }
    if (entry.state === RegistryStates.Conflict) {
      throw new Error(`Plugin "${name}" is in conflict; resolve via enablement (§4.5). Override never bypasses the conflict rule.`)
    }
    if (entry.state === RegistryStates.Incompatible || entry.invalid) {
      throw new Error(`Plugin "${name}" manifest is ${entry.state}; bytes never load (§4.2)`)
    }
    if (entry.manifest?.sdkKeys?.some(key => hooks.isCollided(key))) {
      // §5.2 — a colliding hook key disables declaring plugins with NO
      // partial hand-off; loading bytes would be pointless.
      throw new Error(`Wiring fault: duplicate SDK-hook key for "${name}"; no partial hand-off (§5.2)`)
    }
    if (entry.state === RegistryStates.Loaded && cachedNamespaces.has(entry.recordId)) {
      return {
        name,
        namespace: cachedNamespaces.get(entry.recordId),
        alreadyLoaded: true,
      }
    }
    if (!override && !policy.isAllowed(name, entry.category)) {
      // §5.2 — the policy sits ahead of the bytes. Disabled: never load.
      throw new Error(`Plugin "${name}" is disabled; bytes not loaded (§7.1). Load override is the only bypass (§7.4).`)
    }

    if (entry.category === 'bridge') {
      throw new Error(`Bridge records hand off at session establishment, not module load (§5.4). Use the hub path for "${name}".`)
    }

    try {
      // §2 goal 1 — error containment: the byte handle is guarded, timed; a
      // crashing or hanging plugin faults its own record, never the host.
      const namespace = await withTimeout(entry.byteHandle({ fresh }), initTimeoutMs, `init timeout after ${initTimeoutMs}ms`)
      cachedNamespaces.set(entry.recordId, namespace)

      // §5.2 — hand-off to EVERY registered hook the manifest declares.
      // Order not guaranteed; partial coverage is the plugin's choice.
      for (const key of entry.manifest.sdkKeys) {
        await hooks.handoff({
          key,
          record: entry,
          payload: namespace,
          category: 'in-process',
          reason,
        })
      }

      registry.setState(entry.recordId, RegistryStates.Loaded, 'entrypoint handed off')
      return { name, namespace }
    }
    catch (error) {
      // §7.5 — crash / init timeout => faulted (runtime). Persisted
      // enablement untouched; no automatic crash-loop retry.
      registry.setState(entry.recordId, RegistryStates.Faulted, {
        faultKind: FaultKinds.Runtime,
        detail: String(error?.message ?? error),
      })
      throw error
    }
  }

  /**
   * §5.4 — "a demand-loaded plugin with no surface asking for it does not
   * run": ensureLoaded is the ask; it never bypasses enablement.
   */
  async function ensureLoaded(name) {
    const entry = findLoadableRecord(name)
    if (!entry) {
      return null
    }
    if (entry.state === RegistryStates.Faulted && !cachedNamespaces.has(entry.recordId)) {
      // §5.6 / §7.5 — faulted retries only on explicit ask, never automatically.
      return null
    }
    if (!policy.isAllowed(name, entry.category)) {
      return null
    }
    if (entry.state === RegistryStates.Loaded && cachedNamespaces.has(entry.recordId)) {
      return cachedNamespaces.get(entry.recordId)
    }
    return (await load(name)).namespace
  }

  /**
   * §5.4 — by default NO plugin module bytes load at boot; only enabled +
   * boot opt-in in-process plugins. Manifests are discovery data and may
   * fetch; the guarantee is user awareness and control, not prohibition.
   */
  async function boot() {
    const loadedAtBoot = []
    for (const entry of registry.view()) {
      if (entry.category === 'bridge') {
        continue // bridges have no module bytes to boot-load (§5.4)
      }
      if (policy.wantsBootLoad(entry.name, entry.category)) {
        try {
          await load(entry.name)
          loadedAtBoot.push(entry.name)
        }
        catch (error) {
          log.warn('boot load failed', {
            name: entry.name,
            error: String(error?.message ?? error),
          })
        }
      }
    }
    return loadedAtBoot
  }

  /**
   * §7.2 — live toggle. Enabling a plugin that is already loaded (developer
   * override) or was loaded before re-hands the SAME cached module namespace
   * to the declared hooks — manifest-name identity across the toggle.
   */
  async function enable(name, { recordId } = {}) {
    const entry = recordId
      ? registry.get(recordId)
      : findLoadableRecord(name)
    if (!entry) {
      // Enablement is a NAME-scoped permission that may be granted before a
      // record exists — e.g. an enabled bridge is handed off at connect (§6).
      // Persist the permission; discovery will apply it.
      await policy.setEnabled(name, true, { recordId: recordId ?? null })
      return
    }
    await policy.setEnabled(name, true, { path: entry.path, category: entry.category, recordId: recordId ?? entry.recordId })

    if (entry.state === RegistryStates.Incompatible || entry.invalid) {
      return // enablement recorded but bytes still never load (§4.2)
    }
    if (entry.state === RegistryStates.Conflict) {
      policy.reconcileConflicts(name)
      return
    }
    if (entry.category === 'bridge') {
      return // bridge hand-off is the hub's path (§9.2 step 3)
    }
    registry.setState(entry.recordId, RegistryStates.Enabled, 'user enabled')
    if (cachedNamespaces.has(entry.recordId)) {
      // Re-enable re-hands the same cached namespace (no fresh import). The
      // cache is keyed by RECORD (§4.5: enablement resolution may pick a
      // different record under the same name).
      const namespace = cachedNamespaces.get(entry.recordId)
      for (const key of entry.manifest.sdkKeys) {
        await hooks.handoff({
          key,
          record: registry.get(entry.recordId),
          payload: namespace,
          category: 'in-process',
          reason: 're-enable',
        })
      }
      registry.setState(entry.recordId, RegistryStates.Loaded, 're-handed cached namespace')
    }
  }

  async function disable(name) {
    const entry = findLoadableRecord(name, { prefer: 'live' }) ?? registry.recordsFor(name)[0]
    if (!entry) {
      throw new Error(`Cannot disable undiscovered plugin "${name}"`)
    }
    await policy.setEnabled(name, false, { path: entry.path, category: entry.category })
    if (entry.category === 'bridge') {
      // The hub owns bridge disable semantics (§7.2: delivery cut is external
      // and the socket may stay open). Platform dispatches to it.
      return
    }
    if (entry.state === RegistryStates.Loaded || entry.state === RegistryStates.HandedOff) {
      // §7.2 — the host notifies the declared SDKs; resident code cannot be
      // cut externally and no inertness is promised (namespace stays cached).
      await hooks.notifyDisable({
        record: entry,
        category: entry.category === 'bridge'
          ? 'bridge'
          : 'in-process',
        reason: 'user-disabled',
      })
    }
    if (entry.state !== RegistryStates.Conflict && entry.state !== RegistryStates.Incompatible) {
      registry.setState(entry.recordId, RegistryStates.Disabled, 'user disabled')
    }
  }

  /**
   * §8.3 — developer-tools session reload. The platform only re-runs ITS
   * half of the contract: disable notification, then hand-off. Refresh
   * semantics are plugin/SDK-defined — the hooks see reason 'reload' on
   * both notifications and may keep warm state, exactly as they own the
   * vocabulary. Default mode is HOT: the same cached namespace is
   * re-handed, no byte re-fetch. `{ reimport: true }` additionally busts
   * the module cache so the source re-acquires and the entry re-executes.
   * Reload is a developer-tools action (§7.4 family): it operates on a
   * live session and does not re-ask the enablement gate.
   */
  async function reload(name, { reimport = false } = {}) {
    const entry = findLoadableRecord(name, { prefer: 'live' })
    if (!entry) {
      throw new Error(`No discovered record for plugin "${name}"`)
    }
    if (entry.category === 'bridge') {
      throw new Error(`"${name}" is a bridge: its reload is the reconnect — the connection is its own ask (§6, §9.2)`)
    }
    if (entry.state !== RegistryStates.Loaded && entry.state !== RegistryStates.HandedOff) {
      throw new Error(`Reload applies to a live session; "${name}" is ${entry.state} (§8.3)`)
    }

    await hooks.notifyDisable({ record: entry, category: 'in-process', reason: 'reload' })
    registry.setState(entry.recordId, RegistryStates.Enabled, reimport ? 'reload: re-importing bytes' : 'reload: hot refresh')

    if (!reimport && cachedNamespaces.has(entry.recordId)) {
      const namespace = cachedNamespaces.get(entry.recordId)
      for (const key of entry.manifest.sdkKeys) {
        await hooks.handoff({
          key,
          record: registry.get(entry.recordId),
          payload: namespace,
          category: 'in-process',
          reason: 'reload',
        })
      }
      registry.setState(entry.recordId, RegistryStates.Loaded, 'reload: re-handed cached namespace')
      return { name, namespace, mode: 'hot' }
    }

    cachedNamespaces.delete(entry.recordId)
    const result = await load(name, { override: true, fresh: true, reason: 'reload' })
    return { name, namespace: result.namespace, mode: 'reimport' }
  }

  /**
   * §5.2 — duplicate SDK-hook key: every plugin declaring the colliding key is
   * disabled with no partial hand-off. This is runtime wiring, so persisted
   * enablement is NOT mutated; it clears when the wiring is fixed.
   */
  async function applyWiringFault(key) {
    for (const entry of registry.view()) {
      if (!entry.manifest?.sdkKeys?.includes(key)) {
        continue
      }
      if (entry.state === RegistryStates.Loaded || entry.state === RegistryStates.HandedOff) {
        await hooks.notifyDisable({
          record: entry,
          category: entry.category === 'bridge'
            ? 'bridge'
            : 'in-process',
          reason: 'wiring-fault',
        })
      }
      registry.setState(entry.recordId, RegistryStates.Faulted, { faultKind: FaultKinds.Wiring, detail: `duplicate SDK-hook key "${key}"` })
    }
  }

  /**
   * §7.5 — recovery is "fix the registration", not user re-enable: records
   * fall back to their policy state; loading happens on the next explicit ask.
   */
  function clearWiringFault(key) {
    for (const entry of registry.view()) {
      if (entry.faultKind !== FaultKinds.Wiring) {
        continue
      }
      if (!entry.manifest?.sdkKeys?.includes(key)) {
        continue
      }
      const state = policy.isAllowed(entry.name, entry.category)
        ? RegistryStates.Enabled
        : RegistryStates.Disabled
      registry.setState(entry.recordId, state, 'wiring fixed')
    }
  }

  /**
   * §7.2 — if a running plugin's source disappears: terminal fault, dispose
   * the session, notify the declared SDKs, inform the user (the registry
   * event is the user-facing signal in this trial); no restart restores it
   * and the PERSISTED ENTRY IS DISCARDED.
   */
  async function checkSources() {
    const removed = []
    for (const source of sources) {
      if (typeof source.probe !== 'function') {
        continue
      }
      for (const entry of registry.view()) {
        if (entry.sourceId !== source.id || entry.faultKind === FaultKinds.Terminal) {
          continue
        }
        const alive = await source.probe(entry)
        if (alive) {
          continue
        }
        if (entry.state === RegistryStates.Loaded || entry.state === RegistryStates.HandedOff) {
          await hooks.notifyDisable({ record: entry, category: 'in-process', reason: 'source-removed' })
        }
        // Fresh discovery on reappearance must import fresh bytes, not a
        // cached namespace (§7.2: no action can restore the previous state).
        cachedNamespaces.delete(entry.recordId)
        registry.setState(entry.recordId, RegistryStates.Faulted, { faultKind: FaultKinds.Terminal, detail: 'plugin source disappeared' })
        await policy.forget(entry.name)
        removed.push(entry.name)
      }
    }
    return removed
  }

  function cachedNamespace(name) {
    const entry = findLoadableRecord(name, { prefer: 'live' })
    return entry
      ? cachedNamespaces.get(entry.recordId)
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
    findLoadableRecord,
  }
}

function withTimeout(promise, ms, message) {
  if (!ms || ms <= 0) {
    return promise
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    Promise.resolve(promise).then(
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
