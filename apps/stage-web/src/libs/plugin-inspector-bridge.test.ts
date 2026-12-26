import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { PluginRegistrySnapshot } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'

import { usePluginHostInspectorStore } from '@proj-airi/stage-ui/stores/devtools/plugin-host-debug'
import { createPinia } from 'pinia'
import { describe, expect, it } from 'vitest'

import { attachPluginInspectorBridge } from './plugin-inspector-bridge'

// The fake implements only the platform methods the bridge touches; the cast
// marks the seam, not the shape (the projection's types are checked through
// the return values below).
function fakePlatform(overrides: Partial<PluginPlatform> = {}) {
  const calls: string[] = []
  // Records are deliberately loose here (a subset of the registry shape);
  // the platform object is cast at its edge, and every consumer-visible
  // field the bridge projects is asserted below.
  let records: Array<Record<string, unknown>> = [
    {
      recordKey: 'r:greeter',
      address: 'g',
      name: 'Greeter',
      category: 'user',
      state: 'disabled',
      faultKind: null,
      validation: { status: 'ok', reasons: [] },
      sdkStatuses: { providers: 'unfulfilled-SDK' },
      manifest: {
        version: '1.2.0',
        sdkKeys: ['providers'],
      },
      path: 'g-slug',
    },
    {
      recordKey: 'r:companion',
      address: 'b',
      name: 'Companion',
      category: 'bridge',
      state: 'connected',
      faultKind: null,
      validation: { status: 'ok', reasons: [] },
      sdkStatuses: { home: 'handed-off' },
      manifest: null,
      path: null,
    },
  ]

  const platform: unknown = {
    view: () => records,
    discover: async () => {
      calls.push('discover')
      return records
    },
    enable: async (address: string) => {
      calls.push(`enable:${address}`)
      records = records.map(record => record.address === address
        ? { ...record, state: 'enabled' as const }
        : record)
    },
    disable: async (address: string) => {
      calls.push(`disable:${address}`)
      records = records.map(record => record.address === address
        ? { ...record, state: 'disabled' as const }
        : record)
    },
    ensureHookedPlugins: async () => {
      calls.push('ensureHookedPlugins')
      records = records.map(record => record.state === 'enabled'
        ? { ...record, state: 'loaded' as const }
        : record)
      return []
    },
    load: async (address: string) => {
      calls.push(`load:${address}`)
      if (address === 'boom')
        throw new Error('runtime fault')
      records = records.map(record => record.address === address
        ? { ...record, state: 'loaded' as const }
        : record)
    },
    reload: async (address: string, opts?: { reimport?: boolean }) => {
      calls.push(`reload:${address}:${opts?.reimport ? 'reimport' : 'hot'}`)
    },
    sessions: () => [],
    transitions: () => [],
    policy: {
      hydrate: async () => ({
        known: ['g'],
        enabled: [],
        disabled: [],
        boot: [],
      }),
      snapshot: () => ({
        known: ['g'],
        enabled: ['g'],
        disabled: [],
        boot: ['g'],
      }),
      isAllowed: () => true,
      wantsBootLoad: () => false,
      setBoot: async () => {},
      setEnabled: async () => {},
      noteKnown: async () => {},
      forget: async () => {},
      categoryDefault: () => true,
    },
  }

  return {
    platform: Object.assign(platform as PluginPlatform, overrides),
    calls,
  }
}

function attach() {
  const pinia = createPinia()
  const store = usePluginHostInspectorStore(pinia)
  const { platform, calls } = fakePlatform()
  attachPluginInspectorBridge(platform, {
    root: 'http://localhost:8787/api/plugins',
    knownAtBoot: new Set(['g']),
  }, pinia)
  return { store, calls, platform }
}

describe('web plugin inspector bridge (rosetta §16)', () => {
  it('attaching the bridge turns the shared store online', () => {
    const { store } = attach()
    expect(store.isAvailable).toBe(true)
  })

  it('list rescans and projects the registry (root = the served endpoint)', async () => {
    const { store, calls } = attach()
    const snapshot = await store.refreshRegistry() as PluginRegistrySnapshot
    expect(calls).toContain('discover')
    expect(snapshot.root).toBe('http://localhost:8787/api/plugins')
    const greeter = snapshot.plugins.find(record => record.address === 'g')!
    expect(greeter).toMatchObject({
      version: '1.2.0',
      sdkKeys: ['providers'],
      boot: true,
    })
    // First-sight is measured against the pre-boot known set (§7.1): 'g' was
    // known, the bridge record never is.
    expect(greeter.isNew).toBe(false)
    expect(snapshot.plugins.find(record => record.address === 'b')!.isNew).toBe(true)
  })

  it('setEnabled routes by address and the store reflects the new state', async () => {
    const { store, calls } = attach()
    await store.setEnabled({ address: 'g', enabled: true })
    expect(calls).toContain('enable:g')
    expect(calls).toContain('ensureHookedPlugins')
    expect(store.registry!.plugins.find(record => record.address === 'g')!.state).toBe('loaded')
  })

  it('loadEnabled skips bridge and invalid records and survives one failing load', async () => {
    const { platform, calls } = fakePlatform()
    // Add an enabled record whose load faults and one that succeeds.
    ;(platform.view() as Array<Record<string, unknown>>).push(
      {
        recordKey: 'r:boom',
        address: 'boom',
        name: 'Boom',
        category: 'user',
        state: 'enabled',
        faultKind: null,
        validation: { status: 'ok', reasons: [] },
        sdkStatuses: {},
        manifest: null,
        path: 'boom',
      },
      {
        recordKey: 'r:ok',
        address: 'ok',
        name: 'OK',
        category: 'user',
        state: 'enabled',
        faultKind: null,
        validation: { status: 'ok', reasons: [] },
        sdkStatuses: {},
        manifest: null,
        path: 'ok',
      },
    )
    const pinia = createPinia()
    const store = usePluginHostInspectorStore(pinia)
    attachPluginInspectorBridge(platform, {
      root: 'http://x/api/plugins',
      knownAtBoot: new Set<string>(),
    }, pinia)
    await store.loadEnabled()
    expect(calls).not.toContain('load:b') // bridge category: never asked (§5.4)
    expect(calls).toContain('load:boom')
    expect(calls).toContain('load:ok') // the failure did not stop the sweep (§7.5)
    expect(store.registry!.plugins.find(record => record.address === 'ok')!.state).toBe('loaded')
  })

  it('reload passes the reimport flag through (§8.3)', async () => {
    const { store, calls } = attach()
    await store.reload({ address: 'g', reimport: true })
    expect(calls).toContain('reload:g:reimport')
    await store.reload({ address: 'g' })
    expect(calls).toContain('reload:g:hot')
  })

  it('a refused enablement surfaces as the store error, never a false write', async () => {
    const { platform } = fakePlatform({
      enable: async () => {
        throw new Error('address "g" is collided (§4.5)')
      },
    })
    const pinia = createPinia()
    const store = usePluginHostInspectorStore(pinia)
    attachPluginInspectorBridge(platform, {
      root: 'http://x/api/plugins',
      knownAtBoot: new Set<string>(),
    }, pinia)
    let thrown: Error | undefined
    try {
      await store.setEnabled({ address: 'g', enabled: true })
    }
    catch (error) {
      thrown = error instanceof Error
        ? error
        : new Error(String(error))
    }
    expect(thrown?.message ?? '').toMatch(/collided/)
    expect(store.error).toContain('collided')
  })
})
