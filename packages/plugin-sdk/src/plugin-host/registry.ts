import type { ManifestV1 } from '@proj-airi/plugin-protocol/types'

import type { PluginPackageModule } from './package'

/**
 * §5.6 — The registry. One registry of all plugins, both categories, with one
 * published state model. SDK listings are views over this registry, never
 * parallel truth (§4.4).
 *
 * Platform-agnostic: no `node:` imports (§5.5).
 */

export const RegistryState = {
  Discovered: 'discovered',
  Enabled: 'enabled',
  Disabled: 'disabled',
  Loaded: 'loaded',
  Faulted: 'faulted',
  /**
   * §4.2 / §4.5: grammar failure (any reason, unknown `apiVersion` included —
   * `incompatible` is not a platform state) or an address collision. Listed,
   * nowhere else, never loadable — no enablement path revives it.
   */
  Invalid: 'invalid',
  // Bridge states (§5.6) — established with the hub pass (§9.2); defined here
  // so the published model is single and complete from the start.
  Connected: 'connected',
  /** Hand-off loop completed — a completion record, never a delivery gate (§9.2). */
  HandedOff: 'handed-off',
  Disconnected: 'disconnected',
} as const

export type RegistryStateType = typeof RegistryState[keyof typeof RegistryState]

/**
 * Per-SDK status vocabulary (§4.2, §5.2 — "the platform records per-SDK status
 * only"). `unfulfilled-SDK` lives here rather than as a competing record state
 * because hand-off proceeds for the rest (§5.2).
 */
export const SdkStatus = {
  HandedOff: 'handed-off',
  Unfulfilled: 'unfulfilled-SDK',
  Failed: 'handoff-failed',
  BlockedWiring: 'blocked-wiring',
  /** §7.2 disable notification delivered. */
  Disposed: 'disposed',
} as const

export type SdkStatusType = typeof SdkStatus[keyof typeof SdkStatus]

export const FaultKind = {
  /** §7.5 crash / byte-acquisition timeout. */
  Runtime: 'runtime',
  /** §5.2 duplicate SDK-hook key. */
  Wiring: 'wiring',
  /** §7.2 source disappeared. */
  Terminal: 'terminal',
} as const

export type FaultKindType = typeof FaultKind[keyof typeof FaultKind]

export type PluginCategory = 'bundled' | 'user' | 'bridge'

export interface RegistryRecord {
  /**
   * Unique key per physical record (`<sourceId>:<path>`), used for
   * internal bookkeeping (caches, transitions). Distinct from the identity
   * `address` below: an address collision means two records share one
   * address, and both are kept, listed as `invalid` (§4.5).
   */
  recordKey: string
  /**
   * §4.5 identity: the manifest `id`, or the source path where `id` is
   * absent. Keys enablement (§7.1), addressing, and cross-record grouping.
   */
  address: string
  /** §4.5 display label; duplicates are legal and carry no identity. */
  name: string
  category: PluginCategory
  sourceId: string
  path: string | null
  manifest: ManifestV1 | Record<string, unknown> | null
  /** Module locator material; the host's module loader owns execution (§5.1). */
  module: PluginPackageModule | null
  /** Resolved URL of the manifest's runtime entrypoint; null for bundled namespaces. */
  entryUrl: string | null
  validation: { status: 'ok' | 'invalid', reasons: string[] }
  state: RegistryStateType
  faultKind: FaultKindType | null
  sdkStatuses: Record<string, { status: SdkStatusType, detail?: unknown, updatedAt: number }>
  updatedAt: number
}

export interface RegistryTransitionEvent {
  type: 'transition'
  recordKey: string
  address: string
  name: string
  category: PluginCategory
  from: RegistryStateType
  to: RegistryStateType
  reason?: string
  faultKind: FaultKindType | null
  at: number
}

export interface RegistrySdkStatusEvent {
  type: 'sdk-status'
  recordKey: string
  address: string
  name: string
  category: PluginCategory
  sdkKey: string
  status: SdkStatusType
  detail?: unknown
}

export type RegistryEvent = RegistryTransitionEvent | RegistrySdkStatusEvent

export interface Logger {
  debug: (message: string, fields?: Record<string, unknown>) => void
  info: (message: string, fields?: Record<string, unknown>) => void
  warn: (message: string, fields?: Record<string, unknown>) => void
  error: (message: string, fields?: Record<string, unknown>) => void
}

export const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

export interface CreateRegistryOptions {
  log?: Logger
}

export function createRegistry({ log = noopLogger }: CreateRegistryOptions = {}) {
  const byRecordKey = new Map<string, RegistryRecord>()
  const history: RegistryEvent[] = []
  const listeners = new Set<(event: RegistryEvent) => void>()

  function add(record: RegistryRecord): RegistryRecord {
    // §4.2: every discovered record is LISTED, never silently dropped —
    // including invalid manifests and colliding addresses.
    // Defaults trail the spread: as written before, the record's own (possibly
    // absent-at-runtime, required-on-paper) fields silently clobbered them, so a
    // caller omitting `sdkStatuses`/`faultKind` stored undefined, not the default.
    byRecordKey.set(record.recordKey, {
      ...record,
      transitions: 0,
      sdkStatuses: record.sdkStatuses ?? {},
      faultKind: record.faultKind ?? null,
    } as RegistryRecord)
    return byRecordKey.get(record.recordKey)!
  }

  function get(recordKey: string): RegistryRecord | undefined {
    return byRecordKey.get(recordKey)
  }

  /** All records whose identity address equals `address` (>1 means collision). */
  function recordsAtAddress(address: string): RegistryRecord[] {
    return [
      ...byRecordKey.values(),
    ].filter(record => record.address === address)
  }

  /** §4.5 display name is not identity: this is a lookup convenience, not addressing. */
  function recordsNamed(name: string): RegistryRecord[] {
    return [
      ...byRecordKey.values(),
    ].filter(record => record.name === name)
  }

  function remove(recordKey: string): void {
    byRecordKey.delete(recordKey)
  }

  /**
   * Move a record between registry states. Transitions are observable and
   * published on change (§5.6); disable-notification ordering is not
   * guaranteed (§7.2), so listeners must not assume sequence across plugins.
   */
  function setState(
    recordKey: string,
    state: RegistryStateType,
    reason?: string | { faultKind?: FaultKindType, detail?: string },
  ): RegistryRecord | undefined {
    const record = byRecordKey.get(recordKey)
    if (!record) {
      return undefined
    }
    const from = record.state
    if (from === state && record.faultKind === (state === RegistryState.Faulted
      ? (typeof reason === 'string'
          ? FaultKind.Runtime
          : reason?.faultKind ?? FaultKind.Runtime)
      : record.faultKind)) {
      return record
    }
    record.state = state
    record.faultKind = state === RegistryState.Faulted
      ? (typeof reason === 'string'
          ? FaultKind.Runtime
          : reason?.faultKind ?? FaultKind.Runtime)
      : null
    record.updatedAt = Date.now()

    const event: RegistryTransitionEvent = {
      type: 'transition',
      recordKey,
      address: record.address,
      name: record.name,
      category: record.category,
      from,
      to: state,
      reason: typeof reason === 'string'
        ? reason
        : reason?.detail,
      faultKind: record.faultKind,
      at: record.updatedAt,
    }
    history.push(event)
    log.debug('registry transition', { ...event })
    publish(event)
    return record
  }

  function setSdkStatus(recordKey: string, sdkKey: string, status: SdkStatusType, detail?: unknown): void {
    const record = byRecordKey.get(recordKey)
    if (!record) {
      return
    }
    record.sdkStatuses = {
      ...record.sdkStatuses,
      [sdkKey]: {
        status,
        detail,
        updatedAt: Date.now(),
      },
    }
    record.updatedAt = Date.now()
    publish({
      type: 'sdk-status',
      recordKey,
      address: record.address,
      name: record.name,
      category: record.category,
      sdkKey,
      status,
      detail,
    })
  }

  function publish(event: RegistryEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      }
      catch (error) {
        log.error('registry listener failed', {
          error: String(error),
        })
      }
    }
  }

  function subscribe(listener: (event: RegistryEvent) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** Snapshot view; SDK listings (§4.4) and devtools (§8.3) derive from this. */
  function view(): Array<RegistryRecord> {
    return [
      ...byRecordKey.values(),
    ].map(record => ({
      ...record,
      sdkStatuses: { ...record.sdkStatuses },
    }))
  }

  return {
    add,
    get,
    remove,
    recordsAtAddress,
    recordsNamed,
    setState,
    setSdkStatus,
    subscribe,
    publish,
    view,
    history,
  }
}
