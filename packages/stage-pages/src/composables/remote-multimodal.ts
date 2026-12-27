import type { PlatformInstance } from '@proj-airi/platform'
import type { MultimodalGraphClient } from '@proj-airi/multimodal-sdk'

import { createMultimodalGraphClient, MULTIMODAL_SDK_IDENTITY } from '@proj-airi/multimodal-sdk'

export interface RemoteMultimodalGraph {
  readonly instanceId: string
  readonly client: MultimodalGraphClient
  readonly withdraw: () => Promise<void>
}

/**
 * Other tabs that expose the same multimodal SDK identity. Enumeration is
 * metadata only: it does not request a grant and opens no source.
 */
export async function listRemoteMultimodalInstances(platform: PlatformInstance): Promise<string[]> {
  const enumeration = await platform.enumerate()
  return [...new Set(enumeration.sdks
    .filter(sdk => sdk.identity === MULTIMODAL_SDK_IDENTITY
      && sdk.state === 'Active'
      && sdk.platformInstanceId !== platform.instanceId)
    .map(sdk => sdk.platformInstanceId))]
}

export async function connectRemoteMultimodalGraph(
  platform: PlatformInstance,
  instanceId: string,
): Promise<RemoteMultimodalGraph> {
  const result = await platform.requestCommunication({
    platformInstanceId: instanceId,
    sdkIdentity: MULTIMODAL_SDK_IDENTITY,
  })
  if (result.outcome !== 'granted')
    throw new Error(`The platform refused a multimodal grant for ${instanceId}: ${result.reason}.`)

  let withdrawn = false
  const withdraw = async () => {
    if (withdrawn)
      return
    withdrawn = true
    await result.grant.withdraw()
  }
  const client = createMultimodalGraphClient(async (message) => {
    const reply = await result.grant.exchange(message)
    if (reply.outcome !== 'message')
      throw new Error(`The remote multimodal SDK refused the request (${reply.outcome}): ${reply.reason}`)
    return reply.message
  })
  return { instanceId, client, withdraw }
}
