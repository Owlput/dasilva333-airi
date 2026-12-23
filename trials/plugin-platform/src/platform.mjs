// Assembly of the "core": discovery, policy-gated loading, hand-off, disable
// notification, the plugin registry (§3 vocabulary). One rule governs this
// file: it interprets no contribution, knows no group, and NAMES NO SDK
// VOCABULARY (§1) — hooks and SDKs arrive from the outside, wired by the app.

import { createBridgeHub } from './bridge'
import { createHookStore } from './hooks'
import { createHost } from './host'
import { Categories, createPolicy } from './policy'
import { createRegistry, FaultKinds, RegistryStates, SdkStatuses } from './registry'

function silent() {}
const silentLogger = {
  debug: silent,
  info: silent,
  warn: silent,
  error: silent,
}

export function createPlatform({ store = null, authSdk = null, log = silentLogger, initTimeoutMs = 500 } = {}) {
  const registry = createRegistry({ log })
  const policy = createPolicy({ store, registry, log })
  const hooks = createHookStore({ registry, log })
  const host = createHost({
    registry,
    policy,
    hooks,
    log,
    initTimeoutMs,
  })
  const bridge = createBridgeHub({
    registry,
    policy,
    hooks,
    authSdk,
    log,
  })

  async function registerSdkHook(key, hook) {
    const result = hooks.register(key, hook)
    if (result.collided) {
      // §5.2 — duplicate key registration: disable every plugin declaring the
      // key, no partial hand-off, persisted enablement untouched.
      await host.applyWiringFault(key)
    }
    return result
  }

  function unregisterSdkHook(key, hook) {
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
   * §7.1 — enable/disable is a platform seam visible to the registry: the
   * in-process path goes through the host, the bridge path through the hub
   * (delivery gate is the hub's, not a cooperative SDK call, §7.2).
   */
  async function enable(name, opts = {}) {
    await host.enable(name, opts)
    await bridge.onPluginEnabled(name)
  }

  async function disable(name) {
    await host.disable(name)
    bridge.onPluginDisabled(name)
  }

  function view() {
    return registry.view().map(entry => ({
      recordId: entry.recordId,
      name: entry.name,
      category: entry.category,
      state: entry.state,
      faultKind: entry.faultKind,
      validation: entry.validation,
      conflictWith: entry.conflictWith ?? [],
      sdkStatuses: Object.fromEntries(Object.entries(entry.sdkStatuses ?? {}).map(([key, value]) => [key, value.status])),
      manifest: entry.manifest,
      path: entry.path ?? null,
    }))
  }

  function transitions(name = null) {
    return registry.history.filter(event => event.type === 'transition' && (name === null || event.name === name))
  }

  function bridgeStats(name) {
    return bridge.stats(name)
  }

  /**
   * §8.3 — the session inspector's data: session ids, lifecycle phases,
   * module ids, per-SDK status — derived from the registry, never parallel
   * truth (§4.4).
   */
  function sessions() {
    return registry.view()
      .filter(entry => [
        RegistryStates.Loaded,
        RegistryStates.Connected,
        RegistryStates.HandedOff,
        RegistryStates.Disconnected,
        RegistryStates.Faulted,
      ].includes(entry.state))
      .map(entry => ({
        sessionId: entry.recordId,
        name: entry.name,
        category: entry.category,
        runtime: entry.category === 'bridge'
          ? 'out-of-process'
          : 'in-process',
        phase: entry.state,
        moduleId: `${entry.name}@${entry.sourceId}`,
        sdkStatuses: Object.fromEntries(Object.entries(entry.sdkStatuses ?? {}).map(([key, value]) => [key, value.status])),
      }))
  }

  return {
    registry,
    policy,
    hooks,
    addSource: source => host.addSource(source),
    registerSdkHook,
    unregisterSdkHook,
    start,
    discover: () => host.discover(),
    load: (name, opts) => host.load(name, opts),
    reload: (name, opts) => host.reload(name, opts),
    ensureLoaded: name => host.ensureLoaded(name),
    enable,
    disable,
    setBootPreference: name => policy.setBoot(name, true),
    clearBootPreference: name => policy.setBoot(name, false),
    checkSources: () => host.checkSources(),
    overrideLoad: name => host.load(name, { override: true }),
    overrideBridgeHandoff: name => bridge.overrideHandoff(name),
    attachPeer: conn => bridge.attach(conn),
    view,
    sessions,
    transitions,
    subscribe: listener => registry.subscribe(listener),
    bridgeStats,
    FaultKinds,
    RegistryStates,
    SdkStatuses,
    Categories,
  }
}
