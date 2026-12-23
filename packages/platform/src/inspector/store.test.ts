import type { SdkDefinition } from '../types'

import { describe, expect, it } from 'vitest'

import { createPlatformInstance } from '../instance'
import { createLocalPlatformInspectorBridge } from './store'

function platform() {
  const definition: SdkDefinition = {
    identity: 'test-sdk',
    declaration: { test: true },
    start: () => ({
      receive: bytes => bytes,
    }),
  }
  return createPlatformInstance({
    platformId: 'test',
    instanceId: 'main',
    role: 'master',
    sdks: [definition],
  })
}

describe('platform inspector bridge', () => {
  it('projects the live snapshot and enumeration', async () => {
    const instance = platform()
    await instance.start()
    const bridge = createLocalPlatformInspectorBridge(instance)

    const snapshot = await bridge.inspect()
    expect(snapshot.local).toMatchObject({
      platformId: 'test',
      instanceId: 'main',
      role: 'master',
      platformState: 'Serving',
      state: 'Active',
    })
    expect(snapshot.local.sdks).toEqual([
      { identity: 'test-sdk', state: 'Active', outcome: null },
    ])
    expect(snapshot.enumeration.members.map(member => member.instanceId)).toEqual(['main'])
    expect(snapshot.refreshedAt).toEqual(expect.any(Number))
  })

  it('stops and restarts a real SDK through the same bridge', async () => {
    const instance = platform()
    await instance.start()
    const bridge = createLocalPlatformInspectorBridge(instance)

    const stopped = await bridge.stopSdk('test-sdk')
    expect(stopped.local.sdks[0]).toMatchObject({ state: 'Stopped', outcome: 'stopped' })

    const restarted = await bridge.restartSdk('test-sdk')
    expect(restarted.local.sdks[0]).toMatchObject({ state: 'Active', outcome: null })
  })

  it('reports a disbanded master in the refreshed snapshot', async () => {
    const instance = platform()
    await instance.start()
    const bridge = createLocalPlatformInspectorBridge(instance)

    const snapshot = await bridge.disband()
    expect(snapshot.local.platformState).toBe('Disbanded')
    expect(snapshot.enumeration.complete).toBe(false)
  })
})
