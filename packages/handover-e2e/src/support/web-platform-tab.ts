/**
 * Start one web platform instance through the platform's public transport and
 * discovery interfaces. The app's `startWebPlatformHost` is deliberately not
 * imported here: this is the two-tab test's own composition of the same SDK
 * interface (BroadcastChannel transport → master discovery → platform instance).
 */
import type { PlatformInstance, SdkDefinition } from '@proj-airi/platform'

import {
  createBroadcastChannelPlatformTransport,
  createPlatformInstance,
  findPlatformMasterCandidates,
} from '@proj-airi/platform'

const PLATFORM_ID = 'ai.moeru.airi'

export async function startDiscoveredWebPlatform(
  sdks: readonly SdkDefinition[],
): Promise<PlatformInstance> {
  const instanceId = `web-${globalThis.crypto.randomUUID().slice(0, 8)}`
  const transport = createBroadcastChannelPlatformTransport({ platformId: PLATFORM_ID, instanceId })
  const candidates = await findPlatformMasterCandidates({
    transport,
    platformId: PLATFORM_ID,
    instanceId,
  })
  const role = candidates.length === 0 ? 'master' : 'slave'
  const instance = createPlatformInstance({
    platformId: PLATFORM_ID,
    instanceId,
    role,
    sdks,
    transport,
  })
  await instance.start()
  return instance
}
