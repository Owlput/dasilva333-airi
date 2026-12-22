import { afterEach, describe, expect, it } from 'vitest'

import { createInMemoryPlatformNetwork, createPlatformInstance } from './index'

const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

function createMasterAndWorker() {
  const network = createInMemoryPlatformNetwork()
  const master = createPlatformInstance({
    platformId: 'platform-membership',
    instanceId: 'master',
    masterInstanceId: 'master',
    transport: network.bind('master'),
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
    platformId: 'platform-membership',
    instanceId: 'worker',
    masterInstanceId: 'master',
    transport: network.bind('worker'),
    sdks: [
      {
        identity: 'worker-sdk',
        declaration: { service: 'worker-sdk' },
        start: () => ({
          receive: message => message,
        }),
      },
    ],
  })
  cleanups.push(() => worker.stop(), () => master.stop())
  return { network, master, worker }
}

describe('master membership', () => {
  it('lets a one-instance master report its own membership view', async () => {
    const platform = createPlatformInstance({
      platformId: 'platform-solo',
      instanceId: 'solo',
      masterInstanceId: 'solo',
    })
    cleanups.push(() => platform.stop())
    expect(platform.masterInstanceId).toBe('solo')
    expect(platform.platformState).toBe('Forming')

    await platform.start()
    expect(platform.platformState).toBe('Serving')
    const enumeration = await platform.enumerate()

    expect(enumeration).toMatchObject({
      platformId: 'platform-solo',
      reportingInstanceId: 'solo',
      membershipRevision: 1,
      complete: true,
      members: [
        {
          instanceId: 'solo',
          reachability: 'reachable',
          roles: ['master'],
        },
      ],
    })
    expect(enumeration.sdks).toEqual([])
    await platform.stop()
    expect(platform.platformState).toBe('Unavailable')
  })

  it('aggregates SDK declarations for every member through the master', async () => {
    const { master, worker } = createMasterAndWorker()
    expect(master.platformState).toBe('Forming')
    expect(worker.platformState).toBe('Forming')
    await master.start()
    expect(master.platformState).toBe('Serving')
    await worker.start()
    expect(worker.platformState).toBe('Serving')

    const masterView = await master.enumerate()
    expect(masterView).toEqual({
      platformId: 'platform-membership',
      reportingInstanceId: 'master',
      membershipRevision: 2,
      complete: true,
      members: [
        {
          instanceId: 'master',
          reachability: 'reachable',
          roles: ['master'],
        },
        { instanceId: 'worker', reachability: 'reachable', roles: [] },
      ],
      sdks: [
        {
          identity: 'master-sdk',
          platformInstanceId: 'master',
          state: 'Active',
          declaration: { service: 'master-sdk' },
        },
        {
          identity: 'worker-sdk',
          platformInstanceId: 'worker',
          state: 'Active',
          declaration: { service: 'worker-sdk' },
        },
      ],
    })
    await expect(worker.enumerate()).resolves.toEqual(masterView)
    await expect(worker.enumerateRemote('master')).resolves.toEqual({
      outcome: 'enumerated',
      enumeration: masterView,
    })
  })

  it('marks a view incomplete while a member is unreachable and restores it when reachable again', async () => {
    const { network, master, worker } = createMasterAndWorker()
    await master.start()
    await worker.start()
    await master.enumerate()

    network.setReachable('worker', false)
    const partial = await master.enumerate()
    expect(partial.complete).toBe(false)
    expect(master.platformState).toBe('Serving')
    expect(partial.members).toEqual([
      {
        instanceId: 'master',
        reachability: 'reachable',
        roles: ['master'],
      },
      { instanceId: 'worker', reachability: 'unreachable', roles: [] },
    ])
    expect(partial.sdks.find(sdk => sdk.platformInstanceId === 'worker')).toMatchObject({
      identity: 'worker-sdk',
      state: 'Active',
    })

    network.setReachable('worker', true)
    const restored = await master.enumerate()
    expect(restored.complete).toBe(true)
    expect(restored.members.find(member => member.instanceId === 'worker')).toMatchObject({
      reachability: 'reachable',
    })
  })

  it('returns an incomplete local view when the master is lost', async () => {
    const { master, worker } = createMasterAndWorker()
    await master.start()
    await worker.start()
    const confirmed = await worker.enumerate()
    expect(confirmed.complete).toBe(true)
    expect(worker.platformState).toBe('Serving')

    await expect(master.stop()).resolves.toBe('stopped')
    expect(master.platformState).toBe('Unavailable')
    const fallback = await worker.enumerate()

    expect(fallback.reportingInstanceId).toBe('worker')
    expect(worker.platformState).toBe('Unavailable')
    expect(fallback.membershipRevision).toBe(confirmed.membershipRevision)
    expect(fallback.complete).toBe(false)
    expect(fallback.members).toEqual([
      {
        instanceId: 'master',
        reachability: 'unknown',
        roles: ['master'],
      },
      { instanceId: 'worker', reachability: 'reachable', roles: [] },
    ])
    expect(fallback.sdks).toEqual(confirmed.sdks)
  })

  it('removes a member that stops and increments the membership revision', async () => {
    const { master, worker } = createMasterAndWorker()
    await master.start()
    await worker.start()
    await expect(worker.enumerate()).resolves.toMatchObject({
      membershipRevision: 2,
      complete: true,
    })

    await expect(worker.stop()).resolves.toBe('stopped')
    expect(worker.platformState).toBe('Unavailable')
    expect(master.platformState).toBe('Serving')
    const view = await master.enumerate()

    expect(view).toMatchObject({
      membershipRevision: 3,
      complete: true,
      members: [
        {
          instanceId: 'master',
          reachability: 'reachable',
          roles: ['master'],
        },
      ],
    })
    expect(view.sdks).toEqual([
      {
        identity: 'master-sdk',
        platformInstanceId: 'master',
        state: 'Active',
        declaration: { service: 'master-sdk' },
      },
    ])
  })

  it('lets a member join after its master starts later', async () => {
    const { master, worker } = createMasterAndWorker()
    await worker.start()
    expect(worker.platformState).toBe('Forming')

    const beforeMaster = await worker.enumerate()
    expect(beforeMaster).toMatchObject({
      reportingInstanceId: 'worker',
      complete: false,
      membershipRevision: 0,
      members: [
        { instanceId: 'worker', reachability: 'reachable', roles: [] },
      ],
    })

    await master.start()
    const afterMaster = await worker.enumerate()
    expect(worker.platformState).toBe('Serving')

    expect(afterMaster).toMatchObject({
      reportingInstanceId: 'master',
      complete: true,
      membershipRevision: 2,
      members: [
        {
          instanceId: 'master',
          reachability: 'reachable',
          roles: ['master'],
        },
        { instanceId: 'worker', reachability: 'reachable', roles: [] },
      ],
    })
  })

  it('disbands a reachable platform, withdraws grants and is final', async () => {
    const { master, worker } = createMasterAndWorker()
    await master.start()
    await worker.start()
    const toMaster = await worker.requestCommunication({
      platformInstanceId: 'master',
      sdkIdentity: 'master-sdk',
    })
    const toWorker = await master.requestCommunication({
      platformInstanceId: 'worker',
      sdkIdentity: 'worker-sdk',
    })
    if (toMaster.outcome !== 'granted' || toWorker.outcome !== 'granted')
      throw new Error('Expected grants in both directions before disbanding.')
    const payload = new Uint8Array([1, 2, 3])
    await expect(toMaster.grant.exchange(payload)).resolves.toEqual({ outcome: 'message', message: payload })
    await expect(toWorker.grant.exchange(payload)).resolves.toEqual({ outcome: 'message', message: payload })

    await master.disband()

    expect(master.platformState).toBe('Disbanded')
    expect(worker.platformState).toBe('Disbanded')
    expect(master.state).toBe('Active')
    expect(worker.state).toBe('Active')
    await expect(toMaster.grant.exchange(payload)).resolves.toMatchObject({ outcome: 'refused' })
    await expect(toWorker.grant.exchange(payload)).resolves.toMatchObject({ outcome: 'refused' })
    await expect(worker.requestCommunication({
      platformInstanceId: 'master',
      sdkIdentity: 'master-sdk',
    })).resolves.toMatchObject({ outcome: 'unavailable' })
    await expect(master.enumerate()).resolves.toMatchObject({ complete: false })
    await expect(worker.enumerate()).resolves.toMatchObject({ complete: false })
    await expect(master.disband()).resolves.toBeUndefined()

    await expect(worker.stop()).resolves.toBe('stopped')
    expect(worker.platformState).toBe('Disbanded')
  })

  it('does not claim an unreachable member was disbanded', async () => {
    const { network, master, worker } = createMasterAndWorker()
    await master.start()
    await worker.start()
    const request = await worker.requestCommunication({
      platformInstanceId: 'master',
      sdkIdentity: 'master-sdk',
    })
    if (request.outcome !== 'granted')
      throw new Error('Expected a grant before isolating the worker.')
    const payload = new Uint8Array([4, 5, 6])

    network.setReachable('worker', false)
    await master.disband()
    expect(master.platformState).toBe('Disbanded')
    expect(worker.platformState).toBe('Serving')

    network.setReachable('worker', true)
    await expect(request.grant.exchange(payload)).resolves.toMatchObject({ outcome: 'unavailable' })
    await expect(worker.enumerate()).resolves.toMatchObject({ complete: false })
    expect(worker.platformState).toBe('Unavailable')
  })

  it('refuses disband from a member', async () => {
    const { master, worker } = createMasterAndWorker()
    await master.start()
    await worker.start()

    await expect(worker.disband()).rejects.toMatchObject({
      name: 'PlatformError',
      code: 'not-master',
    })
    expect(master.platformState).toBe('Serving')
    expect(worker.platformState).toBe('Serving')
  })
})
