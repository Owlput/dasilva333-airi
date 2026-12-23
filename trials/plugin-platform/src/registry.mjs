// §5.6 — The registry. One registry of all plugins, both categories, with one
// published state model (§5.6 "exact state names are implementation"). SDK
// listings are views over this registry, never parallel truth (§4.4).
//
// This module is platform-agnostic: no `node:` imports (§5.5).

export const RegistryStates = {
  Discovered: 'discovered',
  Enabled: 'enabled',
  Disabled: 'disabled',
  Loaded: 'loaded',
  Faulted: 'faulted',
  Incompatible: 'incompatible',
  Conflict: 'conflict',
  Connected: 'connected',
  HandedOff: 'handed-off',
  Disconnected: 'disconnected',
}

// Per-SDK status vocabulary (§4.2, §5.2 "the platform records per-SDK status
// only"; `unfulfilled-SDK` lives here rather than as a competing primary
// state because hand-off proceeds for the rest (§5.2)).
export const SdkStatuses = {
  HandedOff: 'handed-off',
  Unfulfilled: 'unfulfilled-SDK',
  Failed: 'handoff-failed',
  BlockedWiring: 'blocked-wiring',
  Disposed: 'disposed', // §7.2 disable notification delivered
}

export const FaultKinds = {
  Runtime: 'runtime', // §7.5 crash / init timeout
  Wiring: 'wiring', // §5.2 duplicate SDK-hook key
  Terminal: 'terminal', // §7.2 source disappeared
}

export const noopLogger = {
  debug(value) {
    return value
  },
  info(value) {
    return value
  },
  warn(value) {
    return value
  },
  error(value) {
    return value
  },
}

export function createRegistry({ log = noopLogger } = {}) {
  const byRecord = new Map()
  const history = []
  const listeners = new Set()

  function add(record) {
    // §4.5: at most one record per name is ever loaded, but every discovered
    // record is LISTED — nothing is silently dropped.
    byRecord.set(record.recordId, normalize(record))
    return byRecord.get(record.recordId)
  }

  function normalize(record) {
    return {
      transitions: 0,
      sdkStatuses: {},
      faultKind: null,
      ...record,
    }
  }

  function recordsFor(name) {
    return [
      ...byRecord.values(),
    ].filter(entry => entry.name === name)
  }

  function get(recordId) {
    return byRecord.get(recordId)
  }

  function remove(recordId) {
    byRecord.delete(recordId)
  }

  /**
   * Move a record between registry states. Transitions are observable and
   * published on change (§5.6); disable-notification ordering is not
   * guaranteed (§7.2), so listeners must not assume sequence across plugins.
   */
  function setState(recordId, state, reason = undefined) {
    const entry = byRecord.get(recordId)
    if (!entry) {
      return undefined
    }
    const from = entry.state
    if (from === state) {
      return entry
    }
    entry.state = state
    entry.faultKind = state === RegistryStates.Faulted
      ? (reason?.faultKind ?? FaultKinds.Runtime)
      : null
    entry.updatedAt = Date.now()

    const event = {
      type: 'transition',
      name: entry.name,
      recordId,
      category: entry.category,
      from,
      to: state,
      reason: typeof reason === 'string'
        ? reason
        : reason?.detail,
      faultKind: entry.faultKind,
      at: entry.updatedAt,
    }
    history.push(event)
    log.debug('registry transition', event)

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
    return entry
  }

  function setSdkStatus(recordId, sdkKey, status, detail = undefined) {
    const entry = byRecord.get(recordId)
    if (!entry) {
      return
    }
    entry.sdkStatuses[sdkKey] = {
      status,
      detail,
      updatedAt: Date.now(),
    }
    entry.updatedAt = Date.now()
    publish({
      type: 'sdk-status',
      name: entry.name,
      recordId,
      category: entry.category,
      sdkKey,
      status,
      detail,
    })
  }

  function publish(event) {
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

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** §4.5 identity: a name may map to conflicting records; both are listed. */
  function markConflict(recordIds, reason) {
    for (const recordId of recordIds) {
      const entry = byRecord.get(recordId)
      if (!entry) {
        continue
      }
      entry.conflictWith = recordIds.filter(id => id !== recordId)
      setState(recordId, RegistryStates.Conflict, reason)
    }
  }

  function clearConflict(recordId) {
    const entry = byRecord.get(recordId)
    if (entry) {
      entry.conflictWith = []
    }
  }

  function view() {
    return [
      ...byRecord.values(),
    ].map(entry => ({
      ...entry,
      sdkStatuses: { ...entry.sdkStatuses },
    }))
  }

  return {
    add,
    get,
    remove,
    recordsFor,
    setState,
    setSdkStatus,
    subscribe,
    publish,
    markConflict,
    clearConflict,
    view,
    history,
  }
}
