import type { PlatformInstanceSnapshot, SdkDefinition, SdkStartContext } from './types'

import { describe, expect, it, vi } from 'vitest'

import { createPlatformInstance, PlatformError } from './index'

describe('platform instance lifecycle', () => {
  it('moves an instance and its SDKs through start to one terminal stop', async () => {
    const stopSdk = vi.fn()
    const revoke = vi.fn()
    const declaration = { service: 'echo' }
    let startedContext: SdkStartContext | undefined
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      host: {
        supply: () => [
          {
            id: 'echo-resource',
            value: { label: 'echo' },
            revoke,
          },
        ],
      },
      sdks: [
        {
          identity: 'echo',
          declaration,
          start(context) {
            startedContext = context
            return {
              receive: message => message,
              stop: stopSdk,
            }
          },
        },
      ],
    })
    const snapshots: PlatformInstanceSnapshot[] = []
    const unsubscribe = platform.subscribe((snapshot) => {
      snapshots.push(snapshot)
    })

    expect(platform.state).toBe('Starting')
    expect(platform.outcome).toBeNull()
    expect(platform.platformState).toBeNull()
    expect(platform.sdks).toEqual([
      { identity: 'echo', state: 'Starting', outcome: null },
    ])
    expect(startedContext).toBeUndefined()

    await platform.start()

    expect(startedContext?.capabilities).toEqual([
      { label: 'echo' },
    ])
    expect(platform.state).toBe('Active')
    expect(platform.sdks).toEqual([
      { identity: 'echo', state: 'Active', outcome: null },
    ])
    expect(snapshots.at(-1)).toMatchObject({ state: 'Active' })
    expect(snapshots.some(snapshot => snapshot.state === 'Starting' && snapshot.sdks[0]?.state === 'Active')).toBe(false)

    const enumeration = await platform.enumerate()
    expect(enumeration).toMatchObject({
      platformId: 'platform-a',
      reportingInstanceId: 'window',
      membershipRevision: 0,
      complete: true,
    })
    expect(enumeration.members).toEqual([
      { instanceId: 'window', reachability: 'reachable', roles: [] },
    ])
    expect(enumeration.sdks).toEqual([
      {
        identity: 'echo',
        platformInstanceId: 'window',
        state: 'Active',
        declaration,
      },
    ])

    await expect(platform.stop()).resolves.toBe('stopped')
    expect(platform.state).toBe('Stopped')
    expect(platform.outcome).toBe('stopped')
    expect(stopSdk).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(snapshots.at(-1)).toMatchObject({ state: 'Stopped', outcome: 'stopped' })

    const stoppedEnumeration = await platform.enumerate()
    expect(stoppedEnumeration.sdks).toEqual([
      {
        identity: 'echo',
        platformInstanceId: 'window',
        state: 'Stopped',
      },
    ])
    expect('declaration' in stoppedEnumeration.sdks[0]!).toBe(false)

    await expect(platform.stop()).resolves.toBe('stopped')
    expect(stopSdk).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledTimes(1)
    await expect(platform.start()).rejects.toMatchObject({
      name: 'PlatformError',
      code: 'invalid-state',
    })
    unsubscribe()
  })

  it('reports a failed SDK start without advertising it and withdraws its supplied capability', async () => {
    const failedRevoke = vi.fn()
    const healthyRevoke = vi.fn()
    const healthyStop = vi.fn()
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      host: {
        supply: ({ sdkIdentity }) => [
          {
            id: `capability-${sdkIdentity}`,
            value: sdkIdentity,
            revoke: sdkIdentity === 'failed'
              ? failedRevoke
              : healthyRevoke,
          },
        ],
      },
      sdks: [
        {
          identity: 'failed',
          declaration: { service: 'failed' },
          start() {
            throw new Error('this SDK rejected its start')
          },
        },
        {
          identity: 'healthy',
          declaration: { service: 'healthy' },
          start() {
            return {
              receive: message => message,
              stop: healthyStop,
            }
          },
        },
      ],
    })

    await platform.start()

    expect(platform.state).toBe('Active')
    expect(platform.sdks).toEqual([
      { identity: 'failed', state: 'Stopped', outcome: 'failed' },
      { identity: 'healthy', state: 'Active', outcome: null },
    ])
    expect(failedRevoke).toHaveBeenCalledTimes(1)
    expect(healthyRevoke).not.toHaveBeenCalled()

    const enumeration = await platform.enumerate()
    expect(enumeration.sdks.find(sdk => sdk.identity === 'failed')).toEqual({
      identity: 'failed',
      platformInstanceId: 'window',
      state: 'Stopped',
    })
    expect(enumeration.sdks.find(sdk => sdk.identity === 'healthy')).toMatchObject({
      state: 'Active',
      declaration: { service: 'healthy' },
    })

    await expect(platform.stop()).resolves.toBe('stopped')
    expect(healthyRevoke).toHaveBeenCalledTimes(1)
  })

  it('does not call an SDK start when the host refuses to supply it', async () => {
    const start = vi.fn<SdkDefinition['start']>()
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      host: {
        supply() {
          throw new Error('host policy refused this SDK')
        },
      },
      sdks: [
        {
          identity: 'needs-host',
          declaration: { service: 'needs-host' },
          start,
        },
      ],
    })

    await platform.start()

    expect(start).not.toHaveBeenCalled()
    expect(platform.state).toBe('Active')
    expect(platform.sdks).toEqual([
      { identity: 'needs-host', state: 'Stopped', outcome: 'failed' },
    ])
  })

  it('rejects duplicate SDK identities before an instance exists', () => {
    const definition: SdkDefinition = {
      identity: 'echo',
      declaration: { service: 'echo' },
      start: () => ({}),
    }
    expect(() => createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      sdks: [definition, definition],
    })).toThrowError(PlatformError)
  })

  it('withdraws one supplied capability without touching another', async () => {
    const revoke = vi.fn()
    const values = [
      { capability: 'a' },
      { capability: 'b' },
    ]
    let suppliedValues: readonly unknown[] = []
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      host: {
        supply: () => [
          { id: 'a', value: values[0], revoke },
          {
            id: 'b',
            value: values[1],
            revoke: vi.fn(),
          },
        ],
      },
      sdks: [
        {
          identity: 'echo',
          declaration: { service: 'echo' },
          start(context) {
            suppliedValues = context.capabilities
            return {}
          },
        },
      ],
    })

    await expect(platform.withdrawHostCapability('echo', 'a')).resolves.toMatchObject({ outcome: 'refused' })
    await platform.start()

    expect(suppliedValues).toEqual(values)
    await expect(platform.withdrawHostCapability('echo', 'a')).resolves.toEqual({ outcome: 'withdrawn' })
    expect(revoke).toHaveBeenCalledTimes(1)
    await expect(platform.withdrawHostCapability('echo', 'a')).resolves.toEqual({ outcome: 'withdrawn' })
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(platform.state).toBe('Active')

    await expect(platform.withdrawHostCapability('echo', 'missing')).resolves.toMatchObject({ outcome: 'unavailable' })
    await expect(platform.stop()).resolves.toBe('stopped')
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('stops and restarts one SDK while leaving its sibling and the platform instance active', async () => {
    const startContexts: SdkStartContext[] = []
    const revoked: string[] = []
    const generations = new Map<string, number>()
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      host: {
        supply: ({ sdkIdentity }) => {
          const generation = (generations.get(sdkIdentity) ?? 0) + 1
          generations.set(sdkIdentity, generation)
          return [
            {
              id: `capability-${sdkIdentity}`,
              value: { sdkIdentity, generation },
              revoke() {
                revoked.push(`${sdkIdentity}:${generation}`)
              },
            },
          ]
        },
      },
      sdks: ['a', 'b'].map(identity => ({
        identity,
        declaration: { service: identity },
        start(context) {
          startContexts.push(context)
          return {}
        },
      })),
    })

    await platform.start()
    expect(platform.sdks).toEqual([
      { identity: 'a', state: 'Active', outcome: null },
      { identity: 'b', state: 'Active', outcome: null },
    ])

    await expect(platform.stopSdk('a')).resolves.toEqual({
      identity: 'a',
      state: 'Stopped',
      outcome: 'stopped',
    })
    expect(platform.state).toBe('Active')
    expect(platform.sdks).toEqual([
      { identity: 'a', state: 'Stopped', outcome: 'stopped' },
      { identity: 'b', state: 'Active', outcome: null },
    ])
    expect(revoked).toEqual(['a:1'])

    await expect(platform.stopSdk('a')).resolves.toEqual({
      identity: 'a',
      state: 'Stopped',
      outcome: 'stopped',
    })
    expect(revoked).toEqual(['a:1'])

    await expect(platform.restartSdk('a')).resolves.toEqual({
      identity: 'a',
      state: 'Active',
      outcome: null,
    })
    expect(startContexts
      .filter(context => context.sdkIdentity === 'a')
      .map(context => context.capabilities[0])).toEqual([
      { sdkIdentity: 'a', generation: 1 },
      { sdkIdentity: 'a', generation: 2 },
    ])

    await expect(platform.restartSdk('a')).rejects.toMatchObject({
      name: 'PlatformError',
      code: 'invalid-state',
    })
    await platform.stop()
    expect([...revoked].sort()).toEqual(['a:1', 'a:2', 'b:1'])
  })
})

describe('platform SDK API lookup', () => {
  it('returns an active SDK handle opaquely and clears it when the SDK stops', async () => {
    const firstHandle = { call: () => 'first' }
    const secondHandle = { call: () => 'second' }
    let handle = firstHandle
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      sdks: [
        {
          identity: 'inference',
          declaration: { service: 'inference' },
          start: () => ({ api: handle }),
        },
        {
          identity: 'no-api',
          declaration: {},
          start: () => ({}),
        },
      ],
    })

    expect(platform.lookupSdk('inference')).toBeUndefined()
    await platform.start()
    expect(platform.lookupSdk<typeof firstHandle>('inference')).toBe(firstHandle)
    expect(platform.lookupSdk('no-api')).toBeUndefined()
    expect(platform.lookupSdk('missing')).toBeUndefined()

    await platform.stopSdk('inference')
    expect(platform.lookupSdk('inference')).toBeUndefined()

    handle = secondHandle
    await platform.restartSdk('inference')
    expect(platform.lookupSdk<typeof secondHandle>('inference')).toBe(secondHandle)
    await platform.stop()
    expect(platform.lookupSdk('inference')).toBeUndefined()
  })

  it('does not expose a handle from an SDK that failed to start', async () => {
    const platform = createPlatformInstance({
      platformId: 'platform-a',
      instanceId: 'window',
      sdks: [
        {
          identity: 'failed',
          declaration: {},
          start: () => {
            throw new Error('unavailable')
          },
        },
      ],
    })

    await platform.start()
    expect(platform.sdks).toEqual([
      { identity: 'failed', state: 'Stopped', outcome: 'failed' },
    ])
    expect(platform.lookupSdk('failed')).toBeUndefined()
    await platform.stop()
  })
})
