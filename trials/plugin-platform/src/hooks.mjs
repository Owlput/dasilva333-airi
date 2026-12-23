// §5.1 — An SDK hook is a per-SDK registration under a stable key. The hook
// receives the raw ESM module namespace (in-process) or the established
// session (out-of-process) for plugins declaring that key, and is notified
// when a plugin is disabled. The SDK interprets the hand-off; the core never
// does (§3) — which is why this file knows nothing about any payload shape.

import { noopLogger, SdkStatuses } from './registry'

export function createHookStore({ registry, log = noopLogger } = {}) {
  const hooks = new Map() // key -> hook[] (length > 1 means a wiring collision)

  function register(key, hook) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error('SDK-hook key must be a non-empty string')
    }
    if (typeof hook?.onHandoffInProcess !== 'function' && typeof hook?.onHandoffBridge !== 'function') {
      throw new TypeError(`SDK hook "${key}" must implement at least one hand-off direction`)
    }
    const current = hooks.get(key) ?? []
    current.push(hook)
    hooks.set(key, current)

    if (current.length > 1) {
      // §5.2: duplicate key registration is a first-party wiring error. Every
      // plugin declaring the colliding key is disabled with no partial
      // hand-off. It is a runtime wiring fault, never a mutation of persisted
      // enablement; it clears when the wiring is fixed.
      log.error('duplicate SDK-hook key registration (wiring fault)', { key })
      return { ok: false, collided: true }
    }
    return { ok: true, collided: false }
  }

  function unregister(key, hook) {
    const current = hooks.get(key)
    if (!current) {
      return false
    }
    const next = hook
      ? current.filter(item => item !== hook)
      : []
    if (next.length === 0) {
      hooks.delete(key)
    }
    else {
      hooks.set(key, next)
    }
    return true
  }

  function get(key) {
    const current = hooks.get(key) ?? []
    return current.length === 1
      ? current[0]
      : null
  }

  function isCollided(key) {
    return (hooks.get(key) ?? []).length > 1
  }

  function collidedKeys() {
    return [
      ...hooks.entries(),
    ].filter(([, list]) => list.length > 1).map(([key]) => key)
  }

  /**
   * Route one declared sdkKey of a record. §5.2: unregistered keys are
   * recorded as per-SDK unfulfilled status (hand-off proceeds to the
   * registered ones; partial coverage is the plugin's choice, not the
   * platform's). Returns the outcome without interpreting the payload.
   */
  async function handoff({ key, record, payload, category, reason = null }) {
    if (isCollided(key)) {
      registry?.setSdkStatus(record.recordId, key, SdkStatuses.BlockedWiring, 'duplicate SDK-hook registration')
      return { key, status: 'blocked-wiring' }
    }
    const hook = get(key)
    if (!hook) {
      registry?.setSdkStatus(record.recordId, key, SdkStatuses.Unfulfilled, 'no registered hook for this SDK key')
      return { key, status: SdkStatuses.Unfulfilled }
    }

    const info = {
      name: record.name,
      recordId: record.recordId,
      category,
      manifest: record.manifest,
      sdkKey: key,
      // §8.3 — why this hand-off happened ('reload' etc.). A platform fact
      // like the disable reason; what it MEANS is the SDK's vocabulary.
      reason,
    }

    try {
      // §2 goal 1 — error containment: a throwing SDK handshake is recorded
      // per-SDK (§7.5 partial hand-off failure) and never takes the host down.
      const guarded = category === 'bridge'
        ? hook.onHandoffBridge?.(payload, info)
        : hook.onHandoffInProcess?.(payload, info)
      await guard(guarded, hook.handoffTimeoutMs)
      registry?.setSdkStatus(record.recordId, key, SdkStatuses.HandedOff)
      return { key, status: SdkStatuses.HandedOff }
    }
    catch (error) {
      registry?.setSdkStatus(record.recordId, key, SdkStatuses.Failed, String(error?.message ?? error))
      return { key, status: SdkStatuses.Failed, error }
    }
  }

  /**
   * §7.2 — disabling notifies the declared SDKs through their disposal hook.
   * Order across SDKs is not guaranteed (same rule as hand-off). The platform
   * guarantee is one-way: after disable no SDK call may reach the plugin;
   * nothing else.
   */
  async function notifyDisable({ record, category, reason }) {
    const info = {
      name: record.name,
      recordId: record.recordId,
      category,
      manifest: record.manifest,
      reason,
    }
    for (const key of record.manifest?.sdkKeys ?? []) {
      // §5.2: hand-off is blocked while keys collide, but the DISABLE
      // notification must still flow — §7.2's one-way guarantee ("after
      // disable, no SDK call may reach the plugin") means every hook that
      // may hold a live contribution hears about it.
      const hookList = hooks.get(key) ?? []
      if (hookList.length === 0) {
        continue
      }
      for (const hook of hookList) {
        try {
          await guard(hook.onDisable?.(info), hook.disableTimeoutMs)
        }
        catch (error) {
          // A faulty SDK disposal cannot trap the host; the notification was
          // still delivered (§7.2 one-way guarantee covers the call, not its
          // success).
          log.warn('SDK onDisable threw', {
            key,
            name: record.name,
            error: String(error?.message ?? error),
          })
        }
      }
      registry?.setSdkStatus(record.recordId, key, SdkStatuses.Disposed, `disable notification delivered (${reason ?? 'n/a'})`)
    }
  }

  function keys() {
    return [
      ...hooks.keys(),
    ]
  }

  return {
    register,
    unregister,
    get,
    handoff,
    notifyDisable,
    isCollided,
    collidedKeys,
    keys,
  }
}

function guard(value, timeoutMs) {
  const promise = Promise.resolve(value)
  if (!timeoutMs || timeoutMs <= 0) {
    return promise
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`SDK hook timed out after ${timeoutMs}ms`)), timeoutMs)
    promise.then(
      (result) => {
        clearTimeout(timer)
        resolve(result)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
