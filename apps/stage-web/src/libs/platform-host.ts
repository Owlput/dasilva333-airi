import type { PlatformInstance, PlatformInstanceRole, PlatformTransport, SdkDefinition } from '@proj-airi/platform'

import { createInferenceSdkDefinition } from '@proj-airi/inference-sdk/inference-api'
import { createPlatformInferenceRemoteEnvironment } from '@proj-airi/inference-sdk/inference-remote'
import { createInferenceSourceResolverFromHost } from '@proj-airi/inference-sdk/inference-source-runs'
import { createMultimodalSdkDefinition } from '@proj-airi/multimodal-sdk'
import {
  createBroadcastChannelPlatformTransport,
  createPlatformInstance,
  createPlatformTokenProvider,
  createWebSocketPlatformTransport,
  findPlatformMasterCandidates,
  getPlatformWebSocketUrl,
  setActivePlatformInstance,
} from '@proj-airi/platform'

import { createWebMultimodalHost } from './multimodal-service'

/**
 * The web app is one runtime scope, so its single platform instance is also its explicit
 * platform host. Tabs do not share JavaScript memory; they reach each other through the
 * same-origin BroadcastChannel transport instead.
 */
let starting: Promise<PlatformInstance> | undefined

export interface WebPlatformHostOptions {
  readonly sdks?: readonly SdkDefinition[]
}

const PLATFORM_ID = 'ai.moeru.airi'

function createWebInstanceId(shared: boolean) {
  const random = globalThis.crypto.randomUUID()
  return `web-${shared ? random : random.slice(0, 8)}`
}

function getSharedPlatformConnection(): { serverUrl: string, masterInstanceId: string } | undefined {
  const masterInstanceId = import.meta.env.VITE_PLATFORM_MASTER_INSTANCE_ID?.trim()
  if (!masterInstanceId)
    return undefined
  return {
    serverUrl: import.meta.env.VITE_SERVER_URL || 'http://localhost:3000',
    masterInstanceId,
  }
}

export function startWebPlatformHost(options: WebPlatformHostOptions = {}): Promise<PlatformInstance> {
  starting ??= (async () => {
    const shared = getSharedPlatformConnection()
    const instanceId = createWebInstanceId(Boolean(shared))
    let role: PlatformInstanceRole
    let transport: PlatformTransport
    if (shared) {
      // Shared-room membership is configured explicitly. Never let a web tab
      // discover or elect a master in this mode.
      role = 'slave'
      transport = createWebSocketPlatformTransport({
        url: getPlatformWebSocketUrl(shared.serverUrl),
        platformId: PLATFORM_ID,
        instanceId,
        getToken: createPlatformTokenProvider({
          serverUrl: shared.serverUrl,
        }),
      })
    }
    else {
      transport = createBroadcastChannelPlatformTransport({ platformId: PLATFORM_ID, instanceId })
      const candidates = await findPlatformMasterCandidates({
        transport,
        platformId: PLATFORM_ID,
        instanceId,
      })
      // A master cannot join a platform that already has one. Only a tab that sees
      // no master becomes one; every other tab joins the discovered master as a slave.
      role = candidates.length === 0 ? 'master' : 'slave'
    }
    const multimodalHost = createWebMultimodalHost(instanceId)
    let instance: PlatformInstance | undefined
    const remote = createPlatformInferenceRemoteEnvironment(() => instance)
    const inference = createInferenceSdkDefinition({
      remote,
      sourceResolver: createInferenceSourceResolverFromHost(multimodalHost.host),
    })
    const multimodal = createMultimodalSdkDefinition(multimodalHost)
    instance = createPlatformInstance({
      platformId: PLATFORM_ID,
      instanceId,
      role,
      ...(shared ? { masterInstanceId: shared.masterInstanceId } : {}),
      sdks: [inference, multimodal, ...(options.sdks ?? [])],
      transport,
    })
    await instance.start()
    const releaseActive = setActivePlatformInstance(instance)

    if (typeof window !== 'undefined') {
      const stopOnPageHide = (event: PageTransitionEvent) => {
        if (event.persisted)
          return
        window.removeEventListener('pagehide', stopOnPageHide)
        void instance.stop().catch((error) => {
          console.warn('[platform] web instance did not stop cleanly:', error)
        }).finally(releaseActive)
      }
      window.addEventListener('pagehide', stopOnPageHide)
    }

    return instance
  })()
  return starting
}
