// §7.1 — The policy. Enablement is the whole permission policy (no groups, no
// module scope, §2 non-goals); a per-plugin boot preference controls load
// TIMING only (§5.4). Persisted alongside application config as
// `{ enabled, known }` (plus the explicit opt-out list that makes the bundled
// default reversible, and the boot list). Platform-agnostic: persistence
// arrives as an injected store (§5.5).

import { RegistryStates } from './registry.mjs'

export const Categories = {
  Bundled: 'bundled',
  User: 'user',
  Bridge: 'bridge',
}

const DEFAULTS = {
  enabled: [],
  disabled: [],
  boot: [],
  known: {},
}

export function createPolicy({ store = null, registry, log = noopLogger } = {}) {
  let state = { ...DEFAULTS }

  // §7.1: the same defaults apply on native and web — only the sources differ.
  // Bundled ships enabled; user-installed and new bridges start disabled.
  function categoryDefault(category) {
    return category === Categories.Bundled
  }

  async function hydrate() {
    if (store) {
      const persisted = await store.load()
      if (persisted) {
        state = normalize(persisted)
      }
    }
    return state
  }

  function normalize(raw) {
    return {
      enabled: [...new Set(raw.enabled ?? [])],
      disabled: [...new Set(raw.disabled ?? [])],
      boot: [...new Set(raw.boot ?? [])],
      known: { ...raw.known },
    }
  }

  // Writes are serialized: discovery notes many records concurrently, and a
  // shared tmp path would race (last-writer-wins on different snapshots).
  let persistChain = Promise.resolve()
  async function persist() {
    persistChain = persistChain.then(async () => {
      if (store) {
        await store.save(structuredClone(state))
      }
    }).catch(() => {})
    return persistChain
  }

  function snapshot() {
    return structuredClone(state)
  }

  /**
   * §7.1 table: enablement is permission, not a promise of execution.
   * Explicit lists win over category defaults in both directions.
   */
  function isAllowed(name, category) {
    if (state.disabled.includes(name)) {
      return false
    }
    if (state.enabled.includes(name)) {
      return true
    }
    return categoryDefault(category)
  }

  /**
   * §5.4: opt-in, per-plugin, default off, in-process only (§5.4 bridges
   * have no module bytes to boot-load). §6 table: boot load also requires
   * enablement — a disabled plugin never loads regardless of boot.
   */
  function wantsBootLoad(name, category) {
    return state.boot.includes(name) && isAllowed(name, category)
  }

  function setBoot(name, on, { persist: write = true } = {}) {
    const next = new Set(state.boot)
    if (on) {
      next.add(name)
    }
    else {
      next.delete(name)
    }
    state.boot = [...next]
    return write ? persist() : Promise.resolve()
  }

  /**
   * §7.1 / §4.5: enablement is THE mechanism for identity-conflict resolution
   * (no separate winner override).
   */
  async function setEnabled(name, enabled, meta = {}) {
    const enabledSet = new Set(state.enabled)
    const disabledSet = new Set(state.disabled)
    if (enabled) {
      enabledSet.add(name)
      disabledSet.delete(name)
    }
    else {
      enabledSet.delete(name)
      disabledSet.add(name)
    }
    state.enabled = [...enabledSet]
    state.disabled = [...disabledSet]
    if (meta.path || meta.category) {
      state.known[name] = { path: meta.path ?? state.known[name]?.path ?? null, category: meta.category ?? state.known[name]?.category ?? null, selected: state.known[name]?.selected ?? null }
    }
    // NOTE (trial finding): §4.5 resolves a name conflict "disables the
    // incumbent, then enables the other — the enablement list is the
    // mechanism", but enablement is keyed by NAME, which both records share.
    // `selected` in the known map is the minimum field that makes the two
    // listed records addressable from one toggle; it persists, so re-enabling
    // reconnects the same plugin identity (§7.2).
    if (enabled && meta.recordId && state.known[name]) {
      state.known[name].selected = meta.recordId
    }
    await persist()
    reconcileConflicts(name)
  }

  function noteKnown(name, meta) {
    if (!state.known[name] || (meta.path && state.known[name].path !== meta.path)) {
      state.known[name] = { path: meta.path ?? state.known[name]?.path ?? null, category: meta.category ?? state.known[name]?.category ?? null, selected: state.known[name]?.selected ?? null }
      return persist()
    }
    return Promise.resolve()
  }

  /**
   * §7.2: when a running plugin's source disappears, the persisted entry is
   * DISCARDED — reappearance plus rescan is fresh discovery with category
   * defaults. §7.5: faults never silently mutate persisted enablement; this
   * is the only non-user path that writes the lists.
   */
  async function forget(name) {
    state.enabled = state.enabled.filter(item => item !== name)
    state.disabled = state.disabled.filter(item => item !== name)
    state.boot = state.boot.filter(item => item !== name)
    delete state.known[name]
    await persist()
  }

  /**
   * §4.5 conflict resolution through enablement: once exactly one record of a
   * colliding name is permitted (or explicitly `selected`), it becomes the
   * winner and the rest stay listed as conflict. No auto-winner otherwise —
   * "neither auto-loads".
   */
  function reconcileConflicts(name) {
    if (!registry) {
      return
    }
    const entries = registry.recordsFor(name)
    const conflicted = entries.filter(entry => entry.state === RegistryStates.Conflict)
    if (conflicted.length === 0) {
      return
    }
    const permitted = conflicted.filter(entry => isAllowed(name, entry.category))
    if (permitted.length === 0) {
      return // nothing permitted: both stay conflict, neither auto-loads
    }

    let winner = null
    if (permitted.length === 1) {
      winner = permitted[0]
    }
    else {
      const selected = state.known[name]?.selected
      winner = permitted.find(entry => entry.recordId === selected) ?? null
    }
    if (!winner) {
      return // ambiguous: stays conflict, never auto-loads (§4.5)
    }

    registry.clearConflict(winner.recordId)
    registry.setState(winner.recordId, RegistryStates.Enabled, 'conflict resolved via enablement')
    for (const entry of conflicted) {
      if (entry.recordId !== winner.recordId) {
        registry.markConflict([entry.recordId], `conflicting record for name "${name}"`)
      }
    }
  }

  function selectedRecordId(name) {
    return state.known[name]?.selected ?? null
  }

  return { hydrate, snapshot, isAllowed, wantsBootLoad, setBoot, setEnabled, noteKnown, forget, reconcileConflicts, categoryDefault, selectedRecordId }
}

function noop(value) {
  return value
}

const noopLogger = { debug: noop, info: noop, warn: noop, error: noop }
