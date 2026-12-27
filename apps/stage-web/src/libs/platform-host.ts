import type { PlatformInstance, PlatformInstanceRole, SdkDefinition } from '@proj-airi/platform'

import { createInferenceSdkDefinition } from '@proj-airi/inference-sdk/inference-api'
import { createPlatformInferenceRemoteEnvironment } from '@proj-airi/inference-sdk/inference-remote'
import { createInferenceSourceResolverFromHost } from '@proj-airi/inference-sdk/inference-source-runs'
import { createMultimodalSdkDefinition } from '@proj-airi/multimodal-sdk'
import {
  createBroadcastChannelPlatformTransport,
  createPlatformInstance,
  findPlatformMasterCandidates,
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

function createWebInstanceId() {
  return `web-${globalThis.crypto.randomUUID().slice(0, 8)}`
}

export function startWebPlatformHost(options: WebPlatformHostOptions = {}): Promise<PlatformInstance> {
  starting ??= (async () => {
    const instanceId = createWebInstanceId()
    const transport = createBroadcastChannelPlatformTransport({ platformId: PLATFORM_ID, instanceId })

    const candidates = await findPlatformMasterCandidates({
      transport,
      platformId: PLATFORM_ID,
      instanceId,
    })
    // A master cannot join a platform that already has one. Only a tab that sees
    // no master becomes one; every other tab joins the discovered master as a slave.
    const role: PlatformInstanceRole = candidates.length === 0 ? 'master' : 'slave'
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
