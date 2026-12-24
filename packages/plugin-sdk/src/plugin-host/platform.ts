import type { BridgeConn } from './bridge'
import type { PluginSource } from './core'
import type { PluginDependencyValues, SdkHook } from './hooks'
import type { PolicyStore } from './policy'
import type { Logger, RegistryEvent, RegistryRecord, RegistryStateType, SdkStatusType } from './registry'

import { createBridgeHub } from './bridge'
import { createPluginHost } from './core'
import { createHookStore } from './hooks'
import { createPolicy } from './policy'
import { createRegistry, FaultKind, noopLogger, RegistryState, SdkStatus } from './registry'

/**
 * Assembly of the "core": discovery, policy-gated loading, hand-off, disable
 * notification, the plugin registry (§3 vocabulary) — and the bridge hub for
 * out-of-process plugins (§9). One rule governs this file: it interprets no
 * contribution, knows no group, and NAMES NO SDK VOCABULARY (§1) — hooks and
 * SDKs arrive from the outside, wired by the app.
 */

export interface CreatePlatformOptions {
  store?: PolicyStore | null
  log?: Logger
  /** §5.2 platform byte-acquisition guard; 0 disables the timer. */
  byteTimeoutMs?: number
  /** Host values available for injection by manifest-declared dependency names. */
  dependencies?: PluginDependencyValues
}

export function createPlatform({ store = null, log = noopLogger, byteTimeoutMs = 0, dependencies = {} }: CreatePlatformOptions = {}) {
  const registry = createRegistry({ log })
  const policy = createPolicy({ store })
  const hooks = createHookStore({ registry, log, dependencies })
  const host = createPluginHost({
    registry,
    policy,
    hooks,
    log,
    byteTimeoutMs,
  })
  const bridge = createBridgeHub({ registry, policy, hooks, log })

  /**
   * §9 — one inbound transport connection (WebSocket peer, IPC, in-memory).
   * `established` is the transport's §9.1 auth outcome; the platform never
   * handles tokens, it only enforces established-session-before-hand-off.
   */
  function attachPeer(conn: BridgeConn, options?: { established?: boolean }) {
    return bridge.attach(conn, options)
  }

  async function registerSdkHook(key: string, hook: SdkHook) {
    const result = hooks.register(key, hook)
    if (result.collided) {
      // §5.2 — duplicate key registration: disable every plugin declaring the
      // key, no partial hand-off, persisted enablement untouched.
      await host.applyWiringFault(key)
    }
    return result
  }

  function unregisterSdkHook(key: string, hook?: SdkHook) {
    hooks.unregister(key, hook)
    if (!hooks.isCollided(key)) {
      host.clearWiringFault(key)
    }
    return hooks.get(key)
  }

  async function start() {
    await policy.hydrate()
    await host.discover()
    const loadedAtBoot = await host.boot()
    return {
      loadedAtBoot,
      view: registry.view(),
    }
  }

  /**
   * §7.1 — enable/disable is a platform seam visible to the registry. The
   * in-process path goes through the host; the bridge path through the hub
   * (delivery is cut externally, not cooperatively — §7.2).
   */
  async function enable(address: string): Promise<void> {
    await host.enable(address)
    await bridge.onEnabled(address)
  }

  async function disable(address: string): Promise<void> {
    await host.disable(address)
    bridge.onDisabled(address)
  }

  function view(): Array<{
    recordKey: string
    address: string
    name: string
    category: RegistryRecord['category']
    state: RegistryRecord['state']
    faultKind: RegistryRecord['faultKind']
    validation: RegistryRecord['validation']
    sdkStatuses: Record<string, SdkStatusType>
    manifest: RegistryRecord['manifest']
    path: string | null
  }> {
    return registry.view().map(entry => ({
      recordKey: entry.recordKey,
      address: entry.address,
      name: entry.name,
      category: entry.category,
      state: entry.state,
      faultKind: entry.faultKind,
      validation: entry.validation,
      sdkStatuses: Object.fromEntries(Object.entries(entry.sdkStatuses).map(([key, value]) => [key, value.status])) as Record<string, SdkStatusType>,
      manifest: entry.manifest,
      path: entry.path,
    }))
  }

  function transitions(address: string | null = null): Array<RegistryEvent> {
    return registry.history.filter(event => event.type === 'transition' && (address === null || event.address === address))
  }

  /**
   * §8.3 — the session inspector's data: session ids, lifecycle phases,
   * module ids, per-SDK status — derived from the registry, never parallel
   * truth (§4.4).
   */
  function sessions() {
    const sessionStates: RegistryStateType[] = [
      RegistryState.Loaded,
      RegistryState.Connected,
      RegistryState.HandedOff,
      RegistryState.Disconnected,
      RegistryState.Faulted,
    ]
    return registry.view()
      .filter(entry => sessionStates.includes(entry.state))
      .map(entry => ({
        sessionId: entry.recordKey,
        address: entry.address,
        name: entry.name,
        category: entry.category,
        runtime: entry.category === 'bridge'
          ? 'out-of-process' as const
          : 'in-process' as const,
        phase: entry.state,
        sdkStatuses: Object.fromEntries(Object.entries(entry.sdkStatuses).map(([key, value]) => [key, value.status])) as Record<string, SdkStatusType>,
      }))
  }

  /**
   * §7.4 — the developer override dispatches by record category: in-process
   * records load bytes past enablement; a disabled CONNECTED bridge can be
   * handed off for debugging too. Invalid records never have either path.
   */
  async function overrideLoad(address: string): Promise<unknown> {
    const entry = host.findRecord(address)
    if (entry?.category === 'bridge') {
      const handedOff = await bridge.overrideHandoff(address)
      if (!handedOff) {
        throw new Error(`Override hand-off needs a live, announced link for "${address}" (§7.4)`)
      }
      return null
    }
    return host.load(address, { override: true })
  }

  /**
   * §8.3 — in-process reload re-runs the platform half on the session (rich
   * result); a bridge's reload IS the reconnect, which just reports whether a
   * live link was dropped (boolean).
   */
  async function reload(address: string, opts?: { reimport?: boolean }): Promise<Awaited<ReturnType<typeof host.reload>> | Awaited<ReturnType<typeof bridge.reload>>> {
    const entry = host.findRecord(address)
    if (entry?.category === 'bridge') {
      return bridge.reload(address)
    }
    return host.reload(address, opts)
  }

  return {
    registry,
    policy,
    hooks,
    bridge,
    addSource: (source: PluginSource) => host.addSource(source),
    registerSdkHook,
    unregisterSdkHook,
    start,
    discover: () => host.discover(),
    load: (address: string, opts?: { override?: boolean, fresh?: boolean, reason?: string | null }) => host.load(address, opts),
    reload,
    ensureLoaded: (address: string) => host.ensureLoaded(address),
    enable,
    disable,
    setBootPreference: (address: string) => policy.setBoot(address, true),
    clearBootPreference: (address: string) => policy.setBoot(address, false),
    checkSources: () => host.checkSources(),
    overrideLoad,
    attachPeer,
    bridgeStats: (address: string) => bridge.stats(address),
    /**
     * §7.2 hub gate for real transports: `null` for non-bridge peers (relay
     * proceeds), `false` for a bridge whose delivery is cut (disabled,
     * faulted, never announced) — enablement + session only, never hand-off
     * completion (§9.2).
     */
    bridgeDeliveryAllowed: (connId: string) => bridge.deliveryAllowed(connId),
    view,
    sessions,
    transitions,
    subscribe: (listener: (event: RegistryEvent) => void) => registry.subscribe(listener),
    RegistryState,
    SdkStatus,
    FaultKind,
  }
}

export type PluginPlatform = ReturnType<typeof createPlatform>
