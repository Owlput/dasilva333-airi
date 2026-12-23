import { createPlatformInstance } from '@proj-airi/platform'
import { describe, expect, it } from 'vitest'

import { createPlatformIpcBroker, createPlatformIpcBrokerTransport } from './ipc-transport'

describe('desktop platform IPC broker', () => {
  it('lets one main master and a renderer slave enumerate one another through the boundary transport', async () => {
    const broker = createPlatformIpcBroker()
    const master = createPlatformInstance({
      platformId: 'test',
      instanceId: 'main',
      role: 'master',
      transport: createPlatformIpcBrokerTransport(broker, 'main'),
    })
    const slave = createPlatformInstance({
      platformId: 'test',
      instanceId: 'renderer-1',
      role: 'slave',
      masterInstanceId: 'main',
      transport: createPlatformIpcBrokerTransport(broker, 'renderer-1'),
    })

    await master.start()
    await slave.start()

    expect(slave.state).toBe('Active')
    expect(slave.platformState).toBe('Serving')
    const view = await slave.enumerate()
    expect(view.complete).toBe(true)
    expect(view.members).toEqual([
      {
        instanceId: 'main',
        reachability: 'reachable',
        roles: ['master'],
      },
      {
        instanceId: 'renderer-1',
        reachability: 'reachable',
        roles: ['slave'],
      },
    ])
    expect(broker.listPeerIds('renderer-1')).toEqual(['main'])
  })

  it('reports an unknown target as unavailable instead of an empty success', async () => {
    const broker = createPlatformIpcBroker()
    await expect(broker.dispatch('renderer-1', 'missing', { type: 'enumerate' })).resolves.toMatchObject({
      outcome: 'unavailable',
    })
  })

  it('turns a throwing endpoint into unknown delivery, not success', async () => {
    const broker = createPlatformIpcBroker()
    broker.attach('renderer-1', async () => {
      throw new Error('socket lost')
    })

    await expect(broker.dispatch('main', 'renderer-1', { type: 'enumerate' })).resolves.toEqual({
      outcome: 'unknown',
      reason: 'socket lost',
    })
  })
})
