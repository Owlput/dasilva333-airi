// §5.5 / §10.1 — the web runtime flavor: identical core guarantees, served
// discovery (§5.3) and Storage-backed policy (§7.1).
import { describe, expect, it } from 'vitest'

import { createPluginModuleLoader } from '../../module-loader'
import { createPlatform } from '../../platform'
import { RegistryState } from '../../registry'
import { createPluginsApiSource, createServedSource, createStoragePolicyStore } from './index'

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
  const platform = createPlatform({
    store: createStoragePolicyStore(storage, 'airi:plugins:v1'),
  })
  let current = plugins
  platform.addSource(createServedSource({
    id: 'served',
    category: 'user',
    list: async () => current.map(p => ({
      path: p.path,
      manifest: p.manifest,
      module: {
        kind: 'namespace' as const,
        load: async () => {
          loads += 1
          return current.find(entry => entry.manifest.name)?.namespace ?? {}
        },
      },
    })),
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
    const namespace = {
      registerChat: () => ({
        send: (t: string) => `web ${t}`,
      }),
    }
    const { platform, loads } = servedPlatform({
      plugins: [
        {
          path: 'https://cdn.example/airi_plugin_manifest.json',
          manifest: {
            apiVersion: 'v1',
            kind: KIND,
            id: 'web-greeter',
            name: 'web-greeter',
            version: '1.0.0',
            sdkKeys: ['chat'],
          },
          namespace,
        },
      ],
    })
    const chatHandoffs: unknown[] = []
    await platform.registerSdkHook('chat', {
      onHandoffInProcess: ns => chatHandoffs.push(ns),
    })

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
    const namespace = {
      registerChat: () => ({
        send: (t: string) => t,
      }),
    }
    const { platform, loads } = servedPlatform({
      plugins: [
        {
          path: 'https://cdn.example/booter/airi_plugin_manifest.json',
          manifest: {
            apiVersion: 'v1',
            kind: KIND,
            id: 'web-booter',
            name: 'booter',
            version: '1.0.0',
            sdkKeys: ['chat'],
          },
          namespace,
        },
      ],
      policy: {
        enabled: ['web-booter'],
        boot: ['web-booter'],
        disabled: [],
        known: [],
      },
    })
    await platform.registerSdkHook('chat', {
      onHandoffInProcess: () => {},
    })
    const boot = await platform.start()
    expect(boot.loadedAtBoot).toEqual(['web-booter'])
    expect(loads()).toBe(1)
  })

  it('a re-requested scan picks up newly served plugins without restart (§5.3, §8.1)', async () => {
    const { platform, addServed } = servedPlatform({ plugins: [] })
    await platform.start()
    expect(platform.view()).toHaveLength(0)

    addServed({
      path: 'https://cdn.example/fresh/airi_plugin_manifest.json',
      manifest: {
        apiVersion: 'v1',
        kind: KIND,
        name: 'fresh',
        version: '1.0.0',
        sdkKeys: ['chat'],
      },
      namespace: {},
    })
    await platform.discover()
    const record = platform.view().find(entry => entry.name === 'fresh')
    expect(record?.state).toBe(RegistryState.Disabled) // user category default
  })

  it('storage-backed policy round-trips through a fresh platform (§7.1)', async () => {
    const storage = fakeStorage()
    const first = createPlatform({
      store: createStoragePolicyStore(storage, 'airi:plugins:v1'),
    })
    first.addSource(createServedSource({
      id: 'served',
      category: 'user',
      list: async () => [
        {
          path: 'https://cdn.example/g/airi_plugin_manifest.json',
          manifest: {
            apiVersion: 'v1',
            kind: KIND,
            id: 'g',
            name: 'g',
            version: '1.0.0',
            sdkKeys: ['chat'],
          },
          module: { kind: 'namespace' as const, load: async () => ({}) },
        },
      ],
    }))
    await first.registerSdkHook('chat', {
      onHandoffInProcess: () => {},
    })
    await first.start()
    await first.enable('g')
    expect(JSON.parse(storage.dump()['airi:plugins:v1'])).toMatchObject({
      enabled: ['g'],
      known: expect.arrayContaining(['g']),
    })

    const second = createPlatform({
      store: createStoragePolicyStore(storage, 'airi:plugins:v1'),
    })
    second.addSource(createServedSource({
      id: 'served',
      category: 'user',
      list: async () => [
        {
          path: 'https://cdn.example/g/airi_plugin_manifest.json',
          manifest: {
            apiVersion: 'v1',
            kind: KIND,
            id: 'g',
            name: 'g',
            version: '1.0.0',
            sdkKeys: ['chat'],
          },
          module: { kind: 'namespace' as const, load: async () => ({}) },
        },
      ],
    }))
    await second.start()
    expect(second.view().find(entry => entry.address === 'g')?.state).toBe(RegistryState.Enabled)
  })
})

// §9 P5 served-lane groundwork — the source speaking apps/server's /api/plugins shape.
describe('plugins api source (served tree, §5.3/§4.1/§7.2)', () => {
  function apiSource(plugins: Array<{ slug: string, manifest: unknown }>, opts: { failFetch?: boolean, notOk?: boolean, category?: 'bundled' | 'user' } = {}) {
    const imports: string[] = []
    const source = createPluginsApiSource({
      category: opts.category,
      listUrl: 'https://host.test/api/plugins',
      fetchImpl: async () => {
        if (opts.failFetch) {
          throw new TypeError('offline')
        }
        return {
          ok: !opts.notOk,
          json: async () => ({ plugins }),
        }
      },
    })
    const moduleLoader = createPluginModuleLoader({
      importModule: async (url) => {
        imports.push(url)
        return { servedFrom: url }
      },
    })
    return { source, imports, moduleLoader }
  }

  const manifest = (over: Record<string, unknown> = {}) => ({
    apiVersion: 'v1',
    kind: KIND,
    version: '1.0.0',
    sdkKeys: ['providers'],
    ...over,
  })

  it('maps the listing to artifact URLs and loads through them', async () => {
    const { source, imports, moduleLoader } = apiSource([
      {
        slug: 'good',
        manifest: manifest({
          id: 'ai.moeru.good',
          name: 'good',
          entrypoints: { web: 'entry.mjs' },
        }),
      },
    ])
    const platform = createPlatform({ store: null, moduleLoader })
    platform.addSource(source)
    const handoffs: Array<Record<string, unknown>> = []
    await platform.registerSdkHook('providers', {
      onHandoffInProcess: ns => handoffs.push(ns as Record<string, unknown>),
    })
    await platform.start()
    await platform.enable('ai.moeru.good')
    await platform.ensureLoaded('ai.moeru.good')

    expect(imports).toEqual(['https://host.test/api/plugins/good/entry.mjs'])
    expect(handoffs[0]).toEqual({ servedFrom: 'https://host.test/api/plugins/good/entry.mjs' })
  })

  it('keeps the API tree user-category by default and allows a first-party bundled listing', () => {
    const plugins = [{
      slug: 'first-party',
      manifest: manifest({ id: 'a.first-party', name: 'first-party', entrypoints: { web: 'entry.mjs' } }),
    }]
    expect(apiSource(plugins).source.category).toBe('user')
    expect(apiSource(plugins, { category: 'bundled' }).source.category).toBe('bundled')
  })

  it('runtime keys resolve web-first with the default fallback, and a missing entry lists then faults (§4.1, §5.1)', async () => {
    const { source, imports, moduleLoader } = apiSource([
      {
        slug: 'both',
        manifest: manifest({
          id: 'a.both',
          name: 'both',
          entrypoints: { node: 'n.mjs', default: 'd.mjs' },
        }),
      },
      {
        slug: 'orphan',
        manifest: manifest({
          id: 'a.orphan',
          name: 'orphan',
          entrypoints: { node: 'n.mjs' },
        }),
      },
    ])
    const platform = createPlatform({ store: null, moduleLoader })
    platform.addSource(source)
    await platform.registerSdkHook('providers', {
      onHandoffInProcess: () => {},
    })
    await platform.start()

    // web key absent → default wins; node-only → NOT picked.
    await platform.enable('a.both')
    await platform.ensureLoaded('a.both')
    expect(imports).toEqual(['https://host.test/api/plugins/both/d.mjs'])

    const orphan = platform.view().find(record => record.address === 'a.orphan')
    expect(orphan).toBeDefined() // it lists — discovery is manifests-only
    await platform.enable('a.orphan')
    await expect(platform.ensureLoaded('a.orphan')).rejects.toThrow(/no entrypoint declared for runtime "web"/)
  })

  it('a failed or non-OK refetch keeps the last snapshot; disappearance sweeps via probe (§7.2)', async () => {
    let plugins: Array<{ slug: string, manifest: unknown }> = [
      {
        slug: 'steady',
        manifest: manifest({
          id: 'a.steady',
          name: 'steady',
          entrypoints: { web: 'e.mjs' },
        }),
      },
    ]
    let mode: Record<string, boolean> = {}
    const source = createPluginsApiSource({
      listUrl: 'https://host.test/api/plugins',
      fetchImpl: async () => {
        if (mode.fail) {
          throw new TypeError('offline')
        }
        if (mode.notOk) {
          return {
            ok: false,
            json: async () => ({ plugins: [] }),
          }
        }
        return {
          ok: true,
          json: async () => ({ plugins }),
        }
      },
    })
    const platform = createPlatform({ store: null })
    platform.addSource(source)
    await platform.registerSdkHook('providers', {
      onHandoffInProcess: () => {},
    })
    await platform.start()
    await platform.enable('a.steady')

    mode = { fail: true }
    await platform.discover()
    await platform.checkSources()
    expect(platform.view().find(r => r.address === 'a.steady')?.state).toBe(RegistryState.Enabled)

    mode = { notOk: true }
    await platform.discover()
    await platform.checkSources()
    expect(platform.view().find(r => r.address === 'a.steady')?.state).toBe(RegistryState.Enabled)

    // The folder really went away: the next good listing sweeps it.
    mode = {}
    plugins = []
    await platform.discover()
    const gone = await platform.checkSources()
    expect(gone).toContain('a.steady')
  })

  it('reimport busts the module cache with a fresh fragment (§8.3)', async () => {
    const { source, imports, moduleLoader } = apiSource([
      {
        slug: 'good',
        manifest: manifest({
          id: 'ai.moeru.good',
          name: 'good',
          entrypoints: { web: 'entry.mjs' },
        }),
      },
    ])
    const platform = createPlatform({ store: null, moduleLoader })
    platform.addSource(source)
    await platform.registerSdkHook('providers', {
      onHandoffInProcess: () => {},
    })
    await platform.start()
    await platform.enable('ai.moeru.good')
    await platform.ensureLoaded('ai.moeru.good')

    await platform.reload('ai.moeru.good', { reimport: true })
    expect(imports).toHaveLength(2)
    expect(imports[1]).toBe('https://host.test/api/plugins/good/entry.mjs#plugin-reload-1')
  })
})
