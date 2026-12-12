// §5.5 / §10.1 — the web runtime flavor: identical core guarantees, served
// discovery (§5.3) and Storage-backed policy (§7.1).
import { describe, expect, it } from 'vitest'

import { createPlatform } from '../../platform'
import { RegistryState } from '../../registry'
import { createServedSource, createStoragePolicyStore } from './index'

const KIND = 'manifest.plugin.airi.moeru.ai'

function fakeStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    dump: () => Object.fromEntries(map),
  }
}

function servedPlatform({ plugins, policy }: {
  plugins: Array<{ path: string, manifest: Record<string, unknown>, namespace: Record<string, unknown> }>
  policy?: Record<string, string[]>
}) {
  let loads = 0
  const storage = fakeStorage()
  if (policy) {
    storage.setItem('airi:plugins:v1', JSON.stringify(policy))
  }
  const platform = createPlatform({ store: createStoragePolicyStore(storage, 'airi:plugins:v1') })
  let current = plugins
  platform.addSource(createServedSource({
    id: 'served',
    category: 'user',
    list: async () => current.map(p => ({ path: p.path, manifest: p.manifest })),
    importEntry: async () => {
      loads += 1
      return current.find(p => p.manifest.name)?.namespace ?? {}
    },
  }))
  return {
    platform,
    loads: () => loads,
    addServed: (plugin: typeof plugins[number]) => {
      current = [...current, plugin]
    },
  }
}

describe('§5.5 web entry — same guarantees as the native one', () => {
  it('manifests only at boot, ZERO bytes unless asked (§5.4)', async () => {
    const namespace = { registerChat: () => ({ send: (t: string) => `web ${t}` }) }
    const { platform, loads } = servedPlatform({
      plugins: [{ path: 'https://cdn.example/airi_plugin_manifest.json', manifest: { apiVersion: 'v1', kind: KIND, id: 'web-greeter', name: 'web-greeter', version: '1.0.0', sdkKeys: ['chat'] }, namespace }],
    })
    const chatHandoffs: unknown[] = []
    await platform.registerSdkHook('chat', { onHandoffInProcess: ns => chatHandoffs.push(ns) })

    const boot = await platform.start()
    expect(boot.loadedAtBoot).toEqual([])
    expect(loads()).toBe(0) // enabled or not: discovery fetched no entry bytes (§5.2)

    // A surface asks — module-granularity law: the enabled module arrives whole (§6).
    await platform.enable('web-greeter')
    await platform.ensureLoaded('web-greeter')
    expect(loads()).toBe(1)
    expect(chatHandoffs[0]).toBe(namespace) // raw namespace, unshaped (§8.2)
    const record = platform.view().find(entry => entry.address === 'web-greeter')
    expect(record?.state).toBe(RegistryState.Loaded)
  })

  it('boot opt-in works on the web entry too (§5.4, §7.1)', async () => {
    const namespace = { registerChat: () => ({ send: (t: string) => t }) }
    const { platform, loads } = servedPlatform({
      plugins: [{ path: 'https://cdn.example/booter/airi_plugin_manifest.json', manifest: { apiVersion: 'v1', kind: KIND, id: 'web-booter', name: 'booter', version: '1.0.0', sdkKeys: ['chat'] }, namespace }],
      policy: { enabled: ['web-booter'], boot: ['web-booter'], disabled: [], known: [] },
    })
    await platform.registerSdkHook('chat', { onHandoffInProcess: () => {} })
    const boot = await platform.start()
    expect(boot.loadedAtBoot).toEqual(['web-booter'])
    expect(loads()).toBe(1)
  })

  it('a re-requested scan picks up newly served plugins without restart (§5.3, §8.1)', async () => {
    const { platform, addServed } = servedPlatform({ plugins: [] })
    await platform.start()
    expect(platform.view()).toHaveLength(0)

    addServed({ path: 'https://cdn.example/fresh/airi_plugin_manifest.json', manifest: { apiVersion: 'v1', kind: KIND, name: 'fresh', version: '1.0.0', sdkKeys: ['chat'] }, namespace: {} })
    await platform.discover()
    const record = platform.view().find(entry => entry.name === 'fresh')
    expect(record?.state).toBe(RegistryState.Disabled) // user category default
  })

  it('storage-backed policy round-trips through a fresh platform (§7.1)', async () => {
    const storage = fakeStorage()
    const first = createPlatform({ store: createStoragePolicyStore(storage, 'airi:plugins:v1') })
    first.addSource(createServedSource({
      id: 'served',
      category: 'user',
      list: async () => [{ path: 'https://cdn.example/g/airi_plugin_manifest.json', manifest: { apiVersion: 'v1', kind: KIND, id: 'g', name: 'g', version: '1.0.0', sdkKeys: ['chat'] } }],
      importEntry: async () => ({}),
    }))
    await first.registerSdkHook('chat', { onHandoffInProcess: () => {} })
    await first.start()
    await first.enable('g')
    expect(JSON.parse(storage.dump()['airi:plugins:v1'])).toMatchObject({ enabled: ['g'], known: expect.arrayContaining(['g']) })

    const second = createPlatform({ store: createStoragePolicyStore(storage, 'airi:plugins:v1') })
    second.addSource(createServedSource({
      id: 'served',
      category: 'user',
      list: async () => [{ path: 'https://cdn.example/g/airi_plugin_manifest.json', manifest: { apiVersion: 'v1', kind: KIND, id: 'g', name: 'g', version: '1.0.0', sdkKeys: ['chat'] } }],
      importEntry: async () => ({}),
    }))
    await second.start()
    expect(second.view().find(entry => entry.address === 'g')?.state).toBe(RegistryState.Enabled)
  })
})
