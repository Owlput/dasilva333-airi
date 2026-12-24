import type { Logger, RegistryRecord, SdkStatusType } from './registry'

import { noopLogger, SdkStatus as Status } from './registry'

/** Host-owned values shared with in-process SDK hooks after a plugin is imported. */
export type PluginDependencyValues = Readonly<Record<string, unknown>>

/**
 * Read-only view of the host's injected dependencies. Lookup never goes through
 * the dependency object's prototype: hosts may inject ordinary objects with
 * arbitrary keys.
 */
export interface PluginDependencyContainer {
  get: <T = unknown>(name: string) => T | undefined
  require: <T = unknown>(name: string) => T
  has: (name: string) => boolean
}

/** Record-scoped values: only dependency names declared by that plugin's manifest are present. */
export interface SdkHookContext {
  readonly dependencies: PluginDependencyContainer
}

/**
 * Snapshot the name-to-value mapping once per hook store. The values stay live
 * (they may be module namespaces, functions, or single-instance services).
 */
export function createPluginDependencyContainer(
  entries: PluginDependencyValues = {},
): PluginDependencyContainer {
  const values = new Map(Object.entries(entries))
  return Object.freeze({
    get: <T = unknown>(name: string) => values.get(name) as T | undefined,
    require: <T = unknown>(name: string) => {
      if (!values.has(name)) {
        throw new Error(`Plugin dependency "${name}" was not provided`)
      }
      return values.get(name) as T
    },
    has: (name: string) => values.has(name),
  })
}

/**
 * §5.1 — An SDK hook is a per-SDK registration under a stable key. It receives
 * the raw ESM module namespace (in-process — §8.2, no export contract) or the
 * established session (out-of-process, hub pass) for plugins declaring that
 * key, and is notified when a plugin is disabled. The SDK interprets the
 * hand-off; the core never does (§3) — this file knows nothing about any
 * payload shape beyond carrying it.
 */

/**
 * §5.1 / §8.2: the hand-off info identifies the record by id and name. Ids
 * (addresses) are the machine key because names may repeat across records
 * (§4.5); SDKs key contributions on the id.
 */
export interface HandoffInfo {
  /** §4.5 record address (manifest id, or source path when absent). */
  address: string
  /** Raw manifest `id` when the author supplied one. */
  id: string | null
  /** §4.5 display label; not an identity — duplicates are legal. */
  name: string
  category: 'in-process' | 'bridge'
  manifest: RegistryRecord['manifest']
  sdkKey: string
  /**
   * §8.3 — why this hand-off happened ('reload', 're-enable', …). A platform
   * fact like the disable reason; what it MEANS is the SDK's vocabulary.
   */
  reason: string | null
}

export interface DisableInfo {
  address: string
  id: string | null
  name: string
  category: 'in-process' | 'bridge'
  manifest: RegistryRecord['manifest']
  /**
   * §7.2 open enumeration: `reload` has pinned semantics (§8.3); any reason
   * without pinned semantics — unknown ones included — behaves as a plain
   * disable.
   */
  reason: string
}

export interface SdkHook {
  /**
   * Receives the raw module namespace. The platform defines no export
   * contract; whatever the namespace holds is vocabulary between the SDK and
   * its plugins (§8.2).
   */
  onHandoffInProcess?: (namespace: unknown, info: HandoffInfo, context: SdkHookContext) => unknown | Promise<unknown>
  /** Receives the established session. Populated with the bridge pass (§9.2). */
  onHandoffBridge?: (session: unknown, info: HandoffInfo, context: SdkHookContext) => unknown | Promise<unknown>
  onDisable?: (info: DisableInfo, context: SdkHookContext) => unknown | Promise<unknown>
  /**
   * §5.2 — the SDK-declared hook guard around its own hand-off. A guard
   * timeout or throw is per-SDK status only, never a record fault (§7.5).
   */
  handoffTimeoutMs?: number
  disableTimeoutMs?: number
}

export interface CreateHookStoreOptions {
  registry?: {
    setSdkStatus: (recordKey: string, sdkKey: string, status: SdkStatusType, detail?: unknown) => void
  } | null
  log?: Logger
  /** Host values available for injection; a plugin receives only names its manifest declares. */
  dependencies?: PluginDependencyValues
}

export function createHookStore({ registry = null, log = noopLogger, dependencies = {} }: CreateHookStoreOptions = {}) {
  // key -> hook[] (length > 1 means a wiring collision, §5.2).
  const hooks = new Map<string, SdkHook[]>()
  const hostDependencies = createPluginDependencyContainer(dependencies)

  function dependencyContextFor(record: RegistryRecord): SdkHookContext {
    const declared = (record.manifest as { dependencies?: unknown } | null)?.dependencies
    const names = Array.isArray(declared)
      ? declared.filter((name): name is string => typeof name === 'string')
      : []
    const values = Object.create(null) as Record<string, unknown>
    for (const name of names) {
      values[name] = hostDependencies.require(name)
    }
    return Object.freeze({
      dependencies: createPluginDependencyContainer(values),
    })
  }

  function register(key: string, hook: SdkHook): { ok: boolean, collided: boolean } {
    if (typeof key !== 'string' || key.length === 0) {
      throw new TypeError('SDK-hook key must be a non-empty string')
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

  function unregister(key: string, hook?: SdkHook): boolean {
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

  function get(key: string): SdkHook | null {
    const current = hooks.get(key) ?? []
    return current.length === 1
      ? current[0]!
      : null
  }

  function isCollided(key: string): boolean {
    return (hooks.get(key) ?? []).length > 1
  }

  function collidedKeys(): string[] {
    return [
      ...hooks.entries(),
    ].filter(([, list]) => list.length > 1).map(([key]) => key)
  }

  function keys(): string[] {
    return [
      ...hooks.keys(),
    ]
  }

  /**
   * Route one declared sdkKey of a record (§5.2). Unregistered keys are
   * recorded as per-SDK unfulfilled status (hand-off proceeds to the
   * registered ones; partial coverage is the plugin's choice, not the
   * platform's). Returns the outcome without interpreting the payload.
   */
  async function handoff({ key, record, payload, category, reason = null }: {
    key: string
    record: RegistryRecord
    payload: unknown
    category: 'in-process' | 'bridge'
    reason?: string | null
  }): Promise<{ key: string, status: SdkStatusType, error?: unknown }> {
    if (isCollided(key)) {
      registry?.setSdkStatus(record.recordKey, key, Status.BlockedWiring, 'duplicate SDK-hook registration')
      return { key, status: Status.BlockedWiring }
    }
    const hook = get(key)
    if (!hook) {
      registry?.setSdkStatus(record.recordKey, key, Status.Unfulfilled, 'no registered hook for this SDK key')
      return { key, status: Status.Unfulfilled }
    }

    const info: HandoffInfo = {
      address: record.address,
      id: typeof record.manifest?.id === 'string'
        ? record.manifest.id
        : null,
      name: record.name,
      category,
      manifest: record.manifest,
      sdkKey: key,
      reason,
    }

    try {
      // §2 goal 1 — error containment: a throwing SDK handshake is recorded
      // per-SDK (§7.5 partial hand-off failure) and never takes the host down.
      const context = dependencyContextFor(record)
      const guarded = category === 'bridge'
        ? hook.onHandoffBridge?.(payload, info, context)
        : hook.onHandoffInProcess?.(payload, info, context)
      await guard(guarded, hook.handoffTimeoutMs)
      registry?.setSdkStatus(record.recordKey, key, Status.HandedOff)
      return { key, status: Status.HandedOff }
    }
    catch (error) {
      registry?.setSdkStatus(record.recordKey, key, Status.Failed, String((error as Error)?.message ?? error))
      return { key, status: Status.Failed, error }
    }
  }

  /**
   * §7.2 — disabling notifies the declared SDKs through their disposal hook.
   * Order across SDKs is not guaranteed (same rule as hand-off). The platform
   * guarantee is one-way: after disable, no SDK call may reach the plugin —
   * nothing else.
   */
  async function notifyDisable({ record, category, reason }: {
    record: RegistryRecord
    category: 'in-process' | 'bridge'
    reason: string
  }): Promise<void> {
    const info: DisableInfo = {
      address: record.address,
      id: typeof record.manifest?.id === 'string'
        ? record.manifest.id
        : null,
      name: record.name,
      category,
      manifest: record.manifest,
      reason,
    }
    const sdkKeys = Array.isArray((record.manifest as { sdkKeys?: unknown })?.sdkKeys)
      ? (record.manifest as { sdkKeys: string[] }).sdkKeys
      : []
    for (const key of sdkKeys) {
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
          await guard(hook.onDisable?.(info, dependencyContextFor(record)), hook.disableTimeoutMs)
        }
        catch (error) {
          // A faulty SDK disposal cannot trap the host; the notification was
          // still delivered (§7.2 one-way guarantee covers the call, not its
          // success).
          log.warn('SDK onDisable threw', {
            key,
            name: record.name,
            error: String((error as Error)?.message ?? error),
          })
        }
      }
      registry?.setSdkStatus(record.recordKey, key, Status.Disposed, `disable notification delivered (${reason})`)
    }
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

function guard(value: unknown, timeoutMs?: number): Promise<unknown> {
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
