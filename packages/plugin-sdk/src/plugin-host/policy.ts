import type { PluginCategory } from './registry'

/**
 * §7.1 — The policy. Enablement is the whole permission policy (no groups, no
 * module scope — §2 non-goals); a per-plugin boot preference controls load
 * TIMING only (§5.4). Persisted alongside application configs as
 * `{ enabled, known }` (§7.1), its entries keyed by record address (§4.5) —
 * here split into explicit `enabled` / `disabled` lists so the bundled
 * default-enabled state is reversibly opt-out-able, plus the `boot` opt-in.
 *
 * Platform-agnostic: persistence arrives as an injected store (§5.5).
 */

export interface PolicyState {
  enabled: string[]
  disabled: string[]
  boot: string[]
  /**
   * §7.1: addresses the platform has seen before — what separates a new peer
   * (category default) from a decided one (retained enablement). Orphaned
   * entries are inert; they are never silently removed and clear only through
   * an explicit user action (§7.2 terminal fault is the one documented,
   * user-visible discard).
   */
  known: string[]
}

export interface PolicyStore {
  load: () => Promise<Partial<PolicyState> | null>
  save: (state: PolicyState) => Promise<void>
}

export interface CreatePolicyOptions {
  store?: PolicyStore | null
  initial?: Partial<PolicyState>
}

export const DEFAULT_POLICY: PolicyState = {
  enabled: [],
  disabled: [],
  boot: [],
  known: [],
}

export function createPolicy({ store = null, initial }: CreatePolicyOptions = {}) {
  let state: PolicyState = normalize(initial ?? DEFAULT_POLICY)

  // §7.1: the same defaults apply on native and web — only the sources differ.
  // Bundled ships enabled; user-installed and new bridges start disabled.
  function categoryDefault(category: PluginCategory): boolean {
    return category === 'bundled'
  }

  function normalize(raw: Partial<PolicyState>): PolicyState {
    return {
      enabled: [
        ...new Set(raw.enabled ?? []),
      ],
      disabled: [
        ...new Set(raw.disabled ?? []),
      ],
      boot: [
        ...new Set(raw.boot ?? []),
      ],
      known: [
        ...new Set(raw.known ?? []),
      ],
    }
  }

  async function hydrate(): Promise<PolicyState> {
    if (store) {
      const persisted = await store.load()
      if (persisted) {
        state = normalize(persisted)
      }
    }
    return { ...state }
  }

  // Writes are serialized: concurrent discovery must not interleave partial
  // snapshots onto a shared temp path (last-writer-wins corruption).
  let persistChain: Promise<void> = Promise.resolve()
  async function persist(): Promise<void> {
    persistChain = persistChain
      .then(async () => {
        if (store) {
          await store.save(structuredClone(state))
        }
      })
      .catch(() => {})
    return persistChain
  }

  function snapshot(): PolicyState {
    return structuredClone(state)
  }

  /**
   * §7.1 table: enablement is permission, not a promise of execution.
   * Explicit lists win over category defaults in both directions.
   */
  function isAllowed(address: string, category: PluginCategory): boolean {
    if (state.disabled.includes(address)) {
      return false
    }
    if (state.enabled.includes(address)) {
      return true
    }
    return categoryDefault(category)
  }

  /**
   * §5.4: opt-in, per-plugin, default off, in-process only (§5.4 — bridges
   * have no module bytes to boot-load). §6 table: boot load also requires
   * enablement — a disabled plugin never loads regardless of boot.
   */
  function wantsBootLoad(address: string, category: PluginCategory): boolean {
    return state.boot.includes(address) && isAllowed(address, category)
  }

  function setBoot(address: string, on: boolean): Promise<void> {
    const next = new Set(state.boot)
    if (on) {
      next.add(address)
    }
    else {
      next.delete(address)
    }
    state = {
      ...state,
      boot: [...next],
    }
    return persist()
  }

  /** §7.1: entries are keyed by record address (§4.5). */
  async function setEnabled(address: string, enabled: boolean): Promise<void> {
    const enabledSet = new Set(state.enabled)
    const disabledSet = new Set(state.disabled)
    if (enabled) {
      enabledSet.add(address)
      disabledSet.delete(address)
    }
    else {
      enabledSet.delete(address)
      disabledSet.add(address)
    }
    state = {
      ...state,
      enabled: [...enabledSet],
      disabled: [...disabledSet],
      known: [
        ...new Set([...state.known, address]),
      ],
    }
    await persist()
  }

  function noteKnown(address: string): Promise<void> {
    if (state.known.includes(address)) {
      return Promise.resolve()
    }
    state = {
      ...state,
      known: [...state.known, address],
    }
    return persist()
  }

  /**
   * §7.2 — when a running plugin's source disappears (terminal fault), the
   * persisted entry is DISCARDED; reappearance plus rescan is a fresh
   * discovery with category defaults. This is the only non-user path that
   * removes entries — §7.5 guarantees ordinary faults never silently mutate
   * persisted enablement, and orphans (renamed `id`, uninstalled) are inert
   * and never auto-pruned.
   */
  async function forget(address: string): Promise<void> {
    state = {
      ...state,
      enabled: state.enabled.filter(item => item !== address),
      disabled: state.disabled.filter(item => item !== address),
      boot: state.boot.filter(item => item !== address),
      known: state.known.filter(item => item !== address),
    }
    await persist()
  }

  return {
    hydrate,
    snapshot,
    isAllowed,
    wantsBootLoad,
    setBoot,
    setEnabled,
    noteKnown,
    forget,
    categoryDefault,
  }
}
