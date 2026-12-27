import { afterEach, describe, expect, it } from 'vitest'

import { createBroadcastChannelPlatformTransport, createPlatformInstance } from '../index'

const encoder = new TextEncoder()
const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  while (cleanups.length)
    await cleanups.pop()!()
})

function uniquePlatformId() {
  return `platform-broadcast-${crypto.randomUUID()}`
}

describe('broadcast-channel platform transport', () => {
  it('discovers the sole master, joins as a slave and carries a cloned message', async () => {
    const platformId = uniquePlatformId()
    const master = createPlatformInstance({
      platformId,
      instanceId: 'master',
      role: 'master',
      transport: createBroadcastChannelPlatformTransport({ platformId, instanceId: 'master' }),
      sdks: [
        {
          identity: 'echo',
          declaration: { service: 'echo' },
          start: () => ({
            receive: message => message,
          }),
        },
      ],
    })
    const slave = createPlatformInstance({
      platformId,
      instanceId: 'slave',
      role: 'slave',
      transport: createBroadcastChannelPlatformTransport({ platformId, instanceId: 'slave' }),
    })
    cleanups.push(async () => {
      await slave.stop()
      await master.stop()
    })

    await master.start()
    await slave.start()

    await expect(slave.enumerate()).resolves.toMatchObject({
      reportingInstanceId: 'master',
      membershipRevision: 2,
      complete: true,
      members: [
        { instanceId: 'master', reachability: 'reachable', roles: ['master'] },
        { instanceId: 'slave', reachability: 'reachable', roles: ['slave'] },
      ],
    })

    const request = await slave.requestCommunication({
      platformInstanceId: 'master',
      sdkIdentity: 'echo',
    })
    if (request.outcome !== 'granted')
      throw new Error(`Expected a grant, got ${request.outcome}: ${request.reason}`)

    const original = encoder.encode('transferred over a BroadcastChannel')
    const mutable = original.slice()
    const pending = request.grant.exchange(mutable)
    mutable.fill(0)
    await expect(pending).resolves.toEqual({ outcome: 'message', message: original })
  })

  it('lists active same-origin listeners and drops a closed one', async () => {
    const platformId = uniquePlatformId()
    const observer = createBroadcastChannelPlatformTransport({ platformId, instanceId: 'observer', peerDiscoveryTimeoutMs: 25 })
    const peer = createBroadcastChannelPlatformTransport({ platformId, instanceId: 'peer', peerDiscoveryTimeoutMs: 25 })
    const closeObserver = await observer.listen(async () => ({ outcome: 'unavailable', reason: 'unused' }))
    const closePeer = await peer.listen(async () => ({ outcome: 'unavailable', reason: 'unused' }))
    cleanups.push(closeObserver.close)

    await expect(observer.listPeerIds()).resolves.toEqual(['peer'])
    await closePeer.close()
    await expect(observer.listPeerIds()).resolves.toEqual([])
  })

  it('reports a missing reply as unknown and refuses requests after close', async () => {
    const platformId = uniquePlatformId()
    const transport = createBroadcastChannelPlatformTransport({
      platformId,
      instanceId: 'alone',
      requestTimeoutMs: 25,
    })
    const listener = await transport.listen(async () => ({ outcome: 'unavailable', reason: 'unused' }))
    cleanups.push(listener.close)

    await expect(transport.request('missing', { type: 'localEnumeration' })).resolves.toMatchObject({
      outcome: 'unknown',
      reason: expect.stringContaining('No BroadcastChannel reply'),
    })

    await listener.close()
    await expect(transport.request('missing', { type: 'localEnumeration' })).resolves.toEqual({
      outcome: 'unavailable',
      reason: 'The BroadcastChannel platform transport is closed.',
    })
    await expect(transport.listen(async () => ({ outcome: 'unavailable', reason: 'unused' }))).rejects.toThrow('closed')
  })
})
