import type { PlatformTransport } from './transport'

export interface PlatformMasterDiscoveryOptions {
  readonly transport: PlatformTransport
  readonly platformId: string
  readonly instanceId: string
}

/**
 * Directly addressable peers that report themselves as the master of this platform.
 *
 * The result may be empty or contain conflicting claims. The platform does not
 * choose a master from several candidates; callers that need one coordinator must
 * require `candidates.length === 1`.
 */
export async function findPlatformMasterCandidates(
  options: PlatformMasterDiscoveryOptions,
): Promise<readonly string[]> {
  let peerIds: readonly string[]
  try {
    peerIds = await options.transport.listPeerIds()
  }
  catch {
    return []
  }

  const candidates = new Set<string>()
  for (const peerId of peerIds) {
    if (peerId === options.instanceId)
      continue

    let reply
    try {
      reply = await options.transport.request(peerId, { type: 'localEnumeration' })
    }
    catch {
      continue
    }

    if (reply.outcome !== 'enumerated'
      || reply.enumeration.reportingInstanceId !== peerId
      || reply.enumeration.platformId !== options.platformId) {
      continue
    }

    const peer = reply.enumeration.members.find(member => member.instanceId === peerId)
    if (peer?.roles.includes('master'))
      candidates.add(peerId)
  }

  return [...candidates]
}
