import { afterEach, describe, expect, it } from 'vitest'

import { createMessagePortPlatformTransport, createPlatformInstance } from '../index'

const encoder = new TextEncoder()
const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

describe('message-port platform transport', () => {
  it('joins a master over MessagePort and carries a cloned communication message', async () => {
    const channel = new MessageChannel()
    const master = createPlatformInstance({
      platformId: 'platform-port',
      instanceId: 'master',
      masterInstanceId: 'master',
      transport: createMessagePortPlatformTransport({
        peers: [
          { instanceId: 'worker', port: channel.port1 },
        ],
      }),
      sdks: [
        {
          identity: 'master-sdk',
          declaration: { service: 'master-sdk' },
          start: () => ({
            receive: message => message,
          }),
        },
      ],
    })
    const worker = createPlatformInstance({
      platformId: 'platform-port',
      instanceId: 'worker',
      masterInstanceId: 'master',
      transport: createMessagePortPlatformTransport({
        peers: [
          { instanceId: 'master', port: channel.port2 },
        ],
      }),
    })
    cleanups.push(() => worker.stop(), () => master.stop())
    await master.start()
    await worker.start()

    const view = await worker.enumerate()
    expect(view).toMatchObject({
      reportingInstanceId: 'master',
      membershipRevision: 2,
      complete: true,
      members: [
        {
          instanceId: 'master',
          reachability: 'reachable',
          roles: ['master'],
        },
        {
          instanceId: 'worker',
          reachability: 'reachable',
          roles: ['slave'],
        },
      ],
    })

    const request = await worker.requestCommunication({
      platformInstanceId: 'master',
      sdkIdentity: 'master-sdk',
    })
    if (request.outcome !== 'granted')
      throw new Error(`Expected a grant, got ${request.outcome}: ${request.reason}`)

    const original = bytes('transferred over a MessagePort')
    const mutable = original.slice()
    const pending = request.grant.exchange(mutable)
    mutable.fill(0)
    await expect(pending).resolves.toEqual({ outcome: 'message', message: original })
  })

  it('settles as unknown when the peer port has no listener and works once it starts listening', async () => {
    const channel = new MessageChannel()
    const caller = createPlatformInstance({
      platformId: 'platform-port',
      instanceId: 'caller',
      transport: createMessagePortPlatformTransport({
        peers: [
          { instanceId: 'target', port: channel.port2 },
        ],
        requestTimeoutMs: 25,
      }),
    })
    const target = createPlatformInstance({
      platformId: 'platform-port',
      instanceId: 'target',
      transport: createMessagePortPlatformTransport({
        peers: [
          { instanceId: 'caller', port: channel.port1 },
        ],
        requestTimeoutMs: 25,
      }),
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
    cleanups.push(async () => {
      await caller.stop()
      channel.port1.close()
    }, () => target.stop())

    await caller.start()
    await expect(caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })).resolves.toMatchObject({ outcome: 'unknown' })

    await target.start()
    const request = await caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })
    if (request.outcome !== 'granted')
      throw new Error(`Expected a grant, got ${request.outcome}: ${request.reason}`)
    await expect(request.grant.exchange(bytes('now reachable'))).resolves.toEqual({
      outcome: 'message',
      message: bytes('now reachable'),
    })
  })
})
