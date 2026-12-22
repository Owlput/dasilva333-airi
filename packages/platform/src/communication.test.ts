import type { PlatformTransport } from './transport'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createInMemoryPlatformNetwork, createPlatformInstance } from './index'

const encoder = new TextEncoder()
const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function deferred(): { promise: Promise<void>, resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function createPair(receive: (message: Uint8Array) => Uint8Array | Promise<Uint8Array> = message => message) {
  const network = createInMemoryPlatformNetwork()
  const callerTransport = network.bind('caller')
  const targetTransport = network.bind('target')
  const targetSdkStop = vi.fn()
  const target = createPlatformInstance({
    platformId: 'platform-lab',
    instanceId: 'target',
    transport: targetTransport,
    sdks: [
      {
        identity: 'echo',
        declaration: { service: 'echo' },
        start: () => ({ receive, stop: targetSdkStop }),
      },
    ],
  })
  const caller = createPlatformInstance({
    platformId: 'platform-lab',
    instanceId: 'caller',
    transport: callerTransport,
  })
  cleanups.push(() => caller.stop(), () => target.stop())
  return {
    network,
    callerTransport,
    targetTransport,
    targetSdkStop,
    caller,
    target,
  }
}

async function connect(receive?: (message: Uint8Array) => Uint8Array | Promise<Uint8Array>) {
  const pair = createPair(receive)
  await pair.target.start()
  await pair.caller.start()
  const request = await pair.caller.requestCommunication({
    platformInstanceId: 'target',
    sdkIdentity: 'echo',
  })
  if (request.outcome !== 'granted')
    throw new Error(`Expected a communication grant, got ${request.outcome}: ${request.reason}`)
  return { ...pair, grant: request.grant }
}

describe('communication through platform instances', () => {
  it('enumerates a peer instance and carries opaque bytes through a grant', async () => {
    const { caller, grant } = await connect()

    const remote = await caller.enumerateRemote('target')
    expect(remote).toEqual({
      outcome: 'enumerated',
      enumeration: {
        platformId: 'platform-lab',
        reportingInstanceId: 'target',
        membershipRevision: 0,
        complete: true,
        members: [
          { instanceId: 'target', reachability: 'reachable', roles: [] },
        ],
        sdks: [
          {
            identity: 'echo',
            platformInstanceId: 'target',
            state: 'Active',
            declaration: { service: 'echo' },
          },
        ],
      },
    })

    const request = bytes('opaque request')
    await expect(grant.exchange(request)).resolves.toEqual({ outcome: 'message', message: request })
    expect(grant.target).toEqual({ platformInstanceId: 'target', sdkIdentity: 'echo' })
  })

  it('reuses one long-lived grant for repeated exchanges until withdrawal', async () => {
    const { grant } = await connect()
    for (const payload of ['first call', 'second call', 'third call']) {
      await expect(grant.exchange(bytes(payload))).resolves.toEqual({
        outcome: 'message',
        message: bytes(payload),
      })
    }
    await expect(grant.withdraw()).resolves.toEqual({ outcome: 'withdrawn' })
    await expect(grant.exchange(bytes('after withdrawal'))).resolves.toMatchObject({ outcome: 'refused' })
  })

  it('withdraws one grant without withdrawing another grant or the supplied capability', async () => {
    const { caller, grant: first } = await connect()
    const secondRequest = await caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })
    if (secondRequest.outcome !== 'granted')
      throw new Error(`Expected the second grant, got ${secondRequest.outcome}: ${secondRequest.reason}`)
    const second = secondRequest.grant

    await expect(first.withdraw()).resolves.toEqual({ outcome: 'withdrawn' })
    await expect(first.exchange(bytes('after first withdrawal'))).resolves.toMatchObject({ outcome: 'refused' })
    await expect(first.withdraw()).resolves.toEqual({ outcome: 'withdrawn' })
    await expect(second.exchange(bytes('second still works'))).resolves.toEqual({
      outcome: 'message',
      message: bytes('second still works'),
    })
    await expect(second.withdraw()).resolves.toEqual({ outcome: 'withdrawn' })
    await expect(second.exchange(bytes('after second withdrawal'))).resolves.toMatchObject({ outcome: 'refused' })
  })

  it('rejects a grant used from another caller boundary', async () => {
    const network = createInMemoryPlatformNetwork()
    const baseCallerTransport = network.bind('caller')
    let capturedGrantId: string | undefined
    const recordingCallerTransport: PlatformTransport = {
      listen: handler => baseCallerTransport.listen(handler),
      listPeerIds: () => baseCallerTransport.listPeerIds(),
      async request(targetInstanceId, request) {
        const reply = await baseCallerTransport.request(targetInstanceId, request)
        if (reply.outcome === 'communicationGranted')
          capturedGrantId = reply.grantId
        return reply
      },
    }
    const intruderTransport = network.bind('intruder')
    const receive = vi.fn((message: Uint8Array) => message)
    const target = createPlatformInstance({
      platformId: 'platform-lab',
      instanceId: 'target',
      transport: network.bind('target'),
      sdks: [
        {
          identity: 'echo',
          declaration: { service: 'echo' },
          start: () => ({ receive }),
        },
      ],
    })
    const caller = createPlatformInstance({
      platformId: 'platform-lab',
      instanceId: 'caller',
      transport: recordingCallerTransport,
    })
    cleanups.push(() => caller.stop(), () => target.stop())
    await target.start()
    await caller.start()

    const requested = await caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })
    if (requested.outcome !== 'granted')
      throw new Error(`Expected a communication grant, got ${requested.outcome}: ${requested.reason}`)
    const grantId = capturedGrantId
    if (!grantId)
      throw new Error('The recording transport did not see the issued grant.')

    const intruding = await intruderTransport.request('target', {
      type: 'exchange',
      grantId,
      message: bytes('stolen grant'),
    })
    expect(intruding).toMatchObject({ outcome: 'refused' })
    expect(receive).not.toHaveBeenCalled()

    await expect(requested.grant.exchange(bytes('legitimate caller'))).resolves.toEqual({
      outcome: 'message',
      message: bytes('legitimate caller'),
    })
    expect(receive).toHaveBeenCalledTimes(1)
  })

  it('lets an accepted exchange settle while withdrawal begins, then refuses later calls', async () => {
    const entered = deferred()
    const release = deferred()
    const receive = vi.fn(async (message: Uint8Array) => {
      entered.resolve()
      await release.promise
      return message
    })
    const { grant } = await connect(receive)

    const request = bytes('already accepted')
    const pending = grant.exchange(request)
    await entered.promise
    await expect(grant.withdraw()).resolves.toEqual({ outcome: 'withdrawn' })
    await expect(grant.exchange(bytes('too late'))).resolves.toMatchObject({ outcome: 'refused' })
    expect(receive).toHaveBeenCalledTimes(1)

    release.resolve()
    await expect(pending).resolves.toEqual({ outcome: 'message', message: request })
  })

  it('keeps concurrent exchanges on one grant distinct', async () => {
    const { grant } = await connect()
    const requests = Array.from({ length: 8 }, (_, index) => bytes(`message-${index}`))
    const replies = await Promise.all(requests.map(request => grant.exchange(request)))
    expect(replies).toEqual(requests.map(request => ({ outcome: 'message', message: request })))
  })

  it('reports unavailable when the target boundary is unreachable or the target platform instance stops', async () => {
    const { caller, network, target, grant } = await connect()

    network.setReachable('target', false)
    await expect(grant.exchange(bytes('during outage'))).resolves.toMatchObject({ outcome: 'unavailable' })

    network.setReachable('target', true)
    await expect(grant.exchange(bytes('after outage'))).resolves.toEqual({
      outcome: 'message',
      message: bytes('after outage'),
    })

    await expect(target.stop()).resolves.toBe('stopped')
    await expect(grant.exchange(bytes('after target stop'))).resolves.toMatchObject({ outcome: 'unavailable' })
    await expect(caller.enumerateRemote('target')).resolves.toMatchObject({ outcome: 'unavailable' })
  })

  it('does not grant access before the target platform instance is active', async () => {
    const pair = createPair()
    await pair.caller.start()
    await expect(pair.caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })).resolves.toMatchObject({ outcome: 'unavailable' })

    await pair.target.start()
    await expect(pair.caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })).resolves.toMatchObject({ outcome: 'granted' })
  })

  it('withdraws a stopped SDK grant, leaves another SDK usable, and gives a restart no old authority', async () => {
    const network = createInMemoryPlatformNetwork()
    const target = createPlatformInstance({
      platformId: 'platform-lab',
      instanceId: 'target',
      transport: network.bind('target'),
      sdks: ['echo', 'other'].map(identity => ({
        identity,
        declaration: { service: identity },
        start: () => ({
          receive: (message: Uint8Array) => message,
        }),
      })),
    })
    const caller = createPlatformInstance({
      platformId: 'platform-lab',
      instanceId: 'caller',
      transport: network.bind('caller'),
    })
    cleanups.push(() => caller.stop(), () => target.stop())
    await target.start()
    await caller.start()

    const echoRequest = await caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })
    const otherRequest = await caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'other',
    })
    if (echoRequest.outcome !== 'granted' || otherRequest.outcome !== 'granted')
      throw new Error('Expected grants for both target SDKs.')
    const payload = bytes('message to the target SDK')

    await expect(target.stopSdk('echo')).resolves.toMatchObject({
      identity: 'echo',
      state: 'Stopped',
      outcome: 'stopped',
    })
    await expect(echoRequest.grant.exchange(payload)).resolves.toMatchObject({ outcome: 'refused' })
    await expect(otherRequest.grant.exchange(payload)).resolves.toEqual({
      outcome: 'message',
      message: payload,
    })

    await expect(target.restartSdk('echo')).resolves.toMatchObject({
      identity: 'echo',
      state: 'Active',
      outcome: null,
    })
    await expect(echoRequest.grant.exchange(payload)).resolves.toMatchObject({ outcome: 'refused' })

    const freshRequest = await caller.requestCommunication({
      platformInstanceId: 'target',
      sdkIdentity: 'echo',
    })
    if (freshRequest.outcome !== 'granted')
      throw new Error(`Expected a fresh grant, got ${freshRequest.outcome}: ${freshRequest.reason}`)
    await expect(freshRequest.grant.exchange(payload)).resolves.toEqual({
      outcome: 'message',
      message: payload,
    })
    await expect(otherRequest.grant.exchange(payload)).resolves.toEqual({
      outcome: 'message',
      message: payload,
    })
  })
})
