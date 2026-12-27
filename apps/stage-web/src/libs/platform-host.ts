import type { PlatformInstance, PlatformInstanceRole, SdkDefinition } from '@proj-airi/platform'

import { createInferenceSdkDefinition } from '@proj-airi/inference-sdk/inference-api'
import {
  createBroadcastChannelPlatformTransport,
  createPlatformInstance,
  findPlatformMasterCandidates,
} from '@proj-airi/platform'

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
    const instance = createPlatformInstance({
      platformId: PLATFORM_ID,
      instanceId,
      role,
      sdks: [createInferenceSdkDefinition(), ...(options.sdks ?? [])],
      transport,
    })
    await instance.start()

    if (typeof window !== 'undefined') {
      const stopOnPageHide = (event: PageTransitionEvent) => {
        if (event.persisted)
          return
        window.removeEventListener('pagehide', stopOnPageHide)
        void instance.stop().catch((error) => {
          console.warn('[platform] web instance did not stop cleanly:', error)
        })
      }
      window.addEventListener('pagehide', stopOnPageHide)
    }

    return instance
  })()
  return starting
}
