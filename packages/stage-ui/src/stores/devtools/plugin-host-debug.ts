import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

// Mirror of the plugin SDK's published model (docs/design-plugin-architecture.md
// §5.6), transported over the tamagotchi IPC seam. Duplicated shapes until
// stage-ui can import @proj-airi/plugin-sdk types without coupling.
export interface PluginRecordSummary {
  recordKey: string
  /** §4.5 identity: manifest `id`, or the source path when absent. */
  address: string
  name: string
  category: 'bundled' | 'user' | 'bridge'
  state: string
  faultKind: string | null
  validation: { status: 'ok' | 'invalid', reasons: string[] }
  sdkStatuses: Record<string, string>
  path: string | null
  version: string | null
  sdkKeys: string[]
  /** First sight (§7.1): the address is not in the policy's `known` set. */
  isNew: boolean
  boot: boolean
}

export interface PluginRegistrySnapshot {
  root: string
  plugins: PluginRecordSummary[]
}

export interface PluginHostSessionSummary {
  sessionId: string
  address: string
  name: string
  category: 'bundled' | 'user' | 'bridge'
  runtime: 'in-process' | 'out-of-process'
  phase: string
  sdkStatuses: Record<string, string>
}

export interface PluginHostTransitionSummary {
  address: string
  from: string
  to: string
  reason?: string
  faultKind: string | null
  at: number
}

export interface PluginHostPolicySummary {
  enabled: string[]
  disabled: string[]
  boot: string[]
  known: string[]
}

export interface PluginHostDebugSnapshot {
  registry: PluginRegistrySnapshot
  sessions: PluginHostSessionSummary[]
  transitions: PluginHostTransitionSummary[]
  policy: PluginHostPolicySummary
  refreshedAt: number
}

interface PluginHostDebugBridge {
  list: () => Promise<PluginRegistrySnapshot>
  setEnabled: (payload: { address: string, enabled: boolean }) => Promise<PluginRegistrySnapshot>
  loadEnabled: () => Promise<PluginRegistrySnapshot>
  load: (payload: { address: string }) => Promise<PluginRegistrySnapshot>
  reload: (payload: { address: string, reimport?: boolean }) => Promise<PluginRegistrySnapshot>
  inspect: () => Promise<PluginHostDebugSnapshot>
}

export const usePluginHostInspectorStore = defineStore('devtools:plugin-host-debug', () => {
  // Runtime bridge injected by the renderer host (Electron).
  //
  // Why this exists:
  // - `stage-pages` is shared by web + desktop.
  // - Plugin-host IPC only exists in desktop (stage-tamagotchi main process).
  // - This store keeps UI code shared, and receives runtime-specific operations via `setBridge(...)`.
  //
  // In web/non-electron runtimes, bridge stays undefined and debug actions fail with a clear message.
  const bridge = ref<PluginHostDebugBridge>()
  const registry = ref<PluginRegistrySnapshot>()
  const sessions = ref<PluginHostSessionSummary[]>([])
  const transitions = ref<PluginHostTransitionSummary[]>([])
  const policy = ref<PluginHostPolicySummary>()
  const refreshedAt = ref<number>()
  const error = ref<string>()
  const loading = ref(false)

  const discoveredPlugins = computed(() => registry.value?.plugins ?? [])
  const enabledPlugins = computed(() => discoveredPlugins.value.filter(plugin => plugin.state === 'enabled' || plugin.state === 'loaded'))
  const loadedPlugins = computed(() => discoveredPlugins.value.filter(plugin => plugin.state === 'loaded'))
  const invalidPlugins = computed(() => discoveredPlugins.value.filter(plugin => plugin.state === 'invalid'))
  const faultedPlugins = computed(() => discoveredPlugins.value.filter(plugin => plugin.state === 'faulted'))
  const isAvailable = computed(() => Boolean(bridge.value))

  function setBridge(nextBridge: PluginHostDebugBridge) {
    // Called by renderer bootstrap once Eventa invoke functions are available.
    // This turns the shared debug page "online" without coupling it to electron-only imports.
    bridge.value = nextBridge
  }

  function clearError() {
    error.value = undefined
  }

  function assignRegistry(nextRegistry: PluginRegistrySnapshot) {
    registry.value = nextRegistry
  }

  function assignInspection(snapshot: PluginHostDebugSnapshot) {
    assignRegistry(snapshot.registry)
    sessions.value = snapshot.sessions
    transitions.value = snapshot.transitions
    policy.value = snapshot.policy
    refreshedAt.value = snapshot.refreshedAt
  }

  async function withBridge<T>(run: (activeBridge: PluginHostDebugBridge) => Promise<T>) {
    // Single guard/flow wrapper for every debug action: runtime gate, loading
    // lifecycle, and error normalization — the registry errors (collision,
    // invalid, disabled) surface here as the user-facing reason (§4.5, §7.4).
    if (!bridge.value) {
      const message = 'Plugin host debug bridge is not available in this runtime.'
      error.value = message
      throw new Error(message)
    }

    loading.value = true
    clearError()
    try {
      return await run(bridge.value)
    }
    catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Plugin host debug request failed.'
      throw cause
    }
    finally {
      loading.value = false
    }
  }

  async function refreshRegistry() {
    const nextRegistry = await withBridge(activeBridge => activeBridge.list())
    assignRegistry(nextRegistry)
    return nextRegistry
  }

  async function refreshInspection() {
    const snapshot = await withBridge(activeBridge => activeBridge.inspect())
    assignInspection(snapshot)
    return snapshot
  }

  async function refreshAll() {
    return refreshInspection()
  }

  async function setEnabled(payload: { address: string, enabled: boolean }) {
    const nextRegistry = await withBridge(activeBridge => activeBridge.setEnabled(payload))
    assignRegistry(nextRegistry)
    await refreshInspection()
    return nextRegistry
  }

  async function loadEnabled() {
    const nextRegistry = await withBridge(activeBridge => activeBridge.loadEnabled())
    assignRegistry(nextRegistry)
    await refreshInspection()
    return nextRegistry
  }

  async function load(payload: { address: string }) {
    const nextRegistry = await withBridge(activeBridge => activeBridge.load(payload))
    assignRegistry(nextRegistry)
    await refreshInspection()
    return nextRegistry
  }

  async function reload(payload: { address: string, reimport?: boolean }) {
    const nextRegistry = await withBridge(activeBridge => activeBridge.reload(payload))
    assignRegistry(nextRegistry)
    await refreshInspection()
    return nextRegistry
  }

  return {
    registry,
    sessions,
    transitions,
    policy,
    refreshedAt,
    loading,
    error,
    discoveredPlugins,
    enabledPlugins,
    loadedPlugins,
    invalidPlugins,
    faultedPlugins,
    isAvailable,

    setBridge,
    clearError,
    refreshRegistry,
    refreshInspection,
    refreshAll,
    setEnabled,
    loadEnabled,
    load,
    reload,
  }
})
