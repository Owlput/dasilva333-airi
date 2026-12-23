import type { PlatformEnumeration, PlatformInstance, PlatformInstanceSnapshot } from '../types'

import { errorMessageFrom } from '@moeru/std'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

/**
 * A developer projection of one platform instance and the membership view it can enumerate.
 * Communication grants are deliberately absent: the platform exposes no listing API for them,
 * and the inspector must not mint authority just to display it.
 */
export interface PlatformInspectorSnapshot {
  readonly local: PlatformInstanceSnapshot
  readonly enumeration: PlatformEnumeration
  readonly refreshedAt: number
}

export interface PlatformInspectorBridge {
  inspect: () => Promise<PlatformInspectorSnapshot>
  stopSdk: (sdkIdentity: string) => Promise<PlatformInspectorSnapshot>
  restartSdk: (sdkIdentity: string) => Promise<PlatformInspectorSnapshot>
  disband: () => Promise<PlatformInspectorSnapshot>
}

function snapshotOf(platform: PlatformInstance): PlatformInstanceSnapshot {
  return {
    platformId: platform.platformId,
    instanceId: platform.instanceId,
    role: platform.role,
    masterInstanceId: platform.masterInstanceId,
    platformState: platform.platformState,
    state: platform.state,
    outcome: platform.outcome,
    sdks: platform.sdks.map(sdk => ({ ...sdk })),
  }
}

/**
 * The in-process lane used by web and by every Electron renderer. Desktop's master lives in
 * main and is visible here through the membership enumeration, not as a locally callable SDK set.
 */
export function createLocalPlatformInspectorBridge(platform: PlatformInstance): PlatformInspectorBridge {
  async function inspect(): Promise<PlatformInspectorSnapshot> {
    return {
      local: snapshotOf(platform),
      enumeration: await platform.enumerate(),
      refreshedAt: Date.now(),
    }
  }

  return {
    inspect,
    async stopSdk(sdkIdentity) {
      await platform.stopSdk(sdkIdentity)
      return inspect()
    },
    async restartSdk(sdkIdentity) {
      await platform.restartSdk(sdkIdentity)
      return inspect()
    },
    async disband() {
      await platform.disband()
      return inspect()
    },
  }
}

export const usePlatformInspectorStore = defineStore('devtools:platform-inspector', () => {
  const bridge = ref<PlatformInspectorBridge>()
  const snapshot = ref<PlatformInspectorSnapshot>()
  const error = ref<string>()
  const loading = ref(false)

  const isAvailable = computed(() => Boolean(bridge.value))
  const local = computed(() => snapshot.value?.local)
  const enumeration = computed(() => snapshot.value?.enumeration)

  function setBridge(nextBridge: PlatformInspectorBridge) {
    bridge.value = nextBridge
    error.value = undefined
  }

  async function withBridge(work: (activeBridge: PlatformInspectorBridge) => Promise<PlatformInspectorSnapshot>) {
    if (!bridge.value) {
      const message = 'Platform inspector bridge is not available in this runtime.'
      error.value = message
      throw new Error(message)
    }

    loading.value = true
    error.value = undefined
    try {
      const nextSnapshot = await work(bridge.value)
      snapshot.value = nextSnapshot
      return nextSnapshot
    }
    catch (cause) {
      error.value = errorMessageFrom(cause) ?? ('Platform inspector request failed.')
      throw cause
    }
    finally {
      loading.value = false
    }
  }

  function refresh() {
    return withBridge(activeBridge => activeBridge.inspect())
  }

  function stopSdk(sdkIdentity: string) {
    return withBridge(activeBridge => activeBridge.stopSdk(sdkIdentity))
  }

  function restartSdk(sdkIdentity: string) {
    return withBridge(activeBridge => activeBridge.restartSdk(sdkIdentity))
  }

  function disband() {
    return withBridge(activeBridge => activeBridge.disband())
  }

  return {
    bridge,
    snapshot,
    error,
    loading,
    isAvailable,
    local,
    enumeration,
    setBridge,
    refresh,
    stopSdk,
    restartSdk,
    disband,
  }
})
