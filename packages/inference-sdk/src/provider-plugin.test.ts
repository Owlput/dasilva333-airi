import type { ProviderPluginHost } from './provider-plugin'

import { describe, expect, it } from 'vitest'

import {
  defineProviderPlugin,
  getProviderPluginService,
  getProviderPluginServiceOwner,
  installProviderPlugins,
  isProviderPlugin,
  PROVIDER_PLUGIN_API,
  providerPluginsOf,
  pullProviderPlugins,
  requireProviderPluginService,
  resetProviderPluginServices,
  setProviderPluginService,
  withdrawProviderPluginServices,
} from './provider-plugin'

function createHost() {
  const providers: unknown[] = []
  const services = new Map<string, unknown>()

  const host: ProviderPluginHost<{ id: string }> = {
    addProviders(next) {
      providers.push(...next)
    },
    addService(service, implementation) {
      services.set(service, implementation)
    },
    session: {},
  }

  return { host, providers, services }
}

describe('provider plugin contract', () => {
  it('pins the api version it was authored against', () => {
    const plugin = defineProviderPlugin({ id: 'provider-x', providers: [] })

    expect(plugin.apiVersion).toBe(PROVIDER_PLUGIN_API)
  })

  it('reads a plugin from a module namespace or from a bare plugin', () => {
    const plugin = defineProviderPlugin({ id: 'provider-x', providers: [{ id: 'x' }] })

    expect(providerPluginsOf({ './plugin.ts': { default: plugin } })).toEqual([plugin])
    expect(providerPluginsOf({ './plugin.ts': plugin })).toEqual([plugin])
  })

  it('ignores a module that exports no plugin', () => {
    expect(providerPluginsOf({ './plugin.ts': { default: { nope: true } } })).toEqual([])
    expect(isProviderPlugin({ apiVersion: 1, id: 'x' })).toBe(false)
  })

  it('adds providers before running install', async () => {
    const { host, providers, services } = createHost()
    const seen: string[] = []

    const plugin = defineProviderPlugin({
      id: 'provider-x',
      providers: [{ id: 'x' }],
      install(host) {
        seen.push(`providers:${providers.length}`)
        host.addService('streamInputTranscription', 'impl')
      },
    })

    const result = installProviderPlugins({ './plugin.ts': { default: plugin } }, host)

    expect(result.installed).toEqual([plugin])
    expect(result.skipped).toEqual([])
    expect(seen).toEqual(['providers:1'])
    expect(providers).toEqual([{ id: 'x' }])
    expect(services.get('streamInputTranscription')).toBe('impl')
  })

  it('skips a plugin authored against another api version', () => {
    const { host, providers } = createHost()
    const plugin = { ...defineProviderPlugin({ id: 'provider-x', providers: [{ id: 'x' }] }), apiVersion: PROVIDER_PLUGIN_API + 1 }

    const result = installProviderPlugins({ './plugin.ts': { default: plugin } }, host)

    expect(result.installed).toEqual([])
    expect(result.skipped).toEqual([plugin])
    expect(providers).toEqual([])
  })
})

describe('pulling provider plugins', () => {
  it('loads every module and installs what arrived', async () => {
    const { host, providers } = createHost()
    const loaded: string[] = []

    const result = await pullProviderPlugins({
      './b/plugin.ts': async () => {
        loaded.push('b')
        return { default: defineProviderPlugin({ id: 'provider-b', providers: [{ id: 'b' }] }) }
      },
      './a/plugin.ts': async () => {
        loaded.push('a')
        return { default: defineProviderPlugin({ id: 'provider-a', providers: [{ id: 'a' }] }) }
      },
    }, host)

    // Stable order, whatever order the map was written in.
    expect(loaded.sort()).toEqual(['a', 'b'])
    expect(result.installed.map(plugin => plugin.id)).toEqual(['provider-a', 'provider-b'])
    expect(result.failed).toEqual([])
    expect(providers).toEqual([{ id: 'a' }, { id: 'b' }])
  })

  it('keeps the plugins that loaded when one module rejects', async () => {
    const { host, providers } = createHost()

    const result = await pullProviderPlugins({
      './broken/plugin.ts': async () => {
        throw new Error('chunk failed to load')
      },
      './ok/plugin.ts': async () => ({ default: defineProviderPlugin({ id: 'provider-ok', providers: [{ id: 'ok' }] }) }),
    }, host)

    expect(result.installed.map(plugin => plugin.id)).toEqual(['provider-ok'])
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]!.path).toBe('./broken/plugin.ts')
    expect(providers).toEqual([{ id: 'ok' }])
  })

  it('installs nothing when there is nothing to pull', async () => {
    const { host, providers } = createHost()

    const result = await pullProviderPlugins({}, host)

    expect(result).toEqual({ installed: [], skipped: [], failed: [] })
    expect(providers).toEqual([])
  })
})

describe('provider plugin services', () => {
  it('round-trips an implementation', () => {
    resetProviderPluginServices()
    setProviderPluginService('embeddingSearchWorker', { worker: true })

    expect(getProviderPluginService('embeddingSearchWorker')).toEqual({ worker: true })
  })

  it('answers undefined for a service no plugin offers', () => {
    resetProviderPluginServices()

    expect(getProviderPluginService('exportMotionToVRMA')).toBeUndefined()
  })

  it('throws when a required service has no implementation', () => {
    resetProviderPluginServices()

    expect(() => requireProviderPluginService('streamInputTranscription')).toThrow(/No plugin implements/)
  })

  it('drops every service on reset', () => {
    setProviderPluginService('streamInputTranscription', 'impl')
    resetProviderPluginServices()

    expect(getProviderPluginService('streamInputTranscription')).toBeUndefined()
  })
})

describe('per-record service ownership', () => {
  // A host that writes through to the module registry the consumers actually read.
  function createForwardingHost() {
    const providers: unknown[] = []
    const host: ProviderPluginHost<{ id: string }> = {
      addProviders: next => providers.push(...next),
      addService: (service, implementation, owner) => setProviderPluginService(service, implementation, owner),
      session: {},
    }
    return { host, providers }
  }

  it('installProviderPlugins tags services with the plugin id', () => {
    resetProviderPluginServices()
    const { host } = createForwardingHost()
    const plugin = defineProviderPlugin({
      id: 'provider-owned',
      providers: [],
      install: scoped => scoped.addService('embeddingSearchWorker', { worker: true }),
    })

    installProviderPlugins({ './plugin.ts': { default: plugin } }, host)

    expect(getProviderPluginService('embeddingSearchWorker')).toEqual({ worker: true })
    expect(getProviderPluginServiceOwner('embeddingSearchWorker')).toBe('provider-owned')
  })

  it('an explicit owner passed to addService wins over the plugin id', () => {
    resetProviderPluginServices()
    const { host } = createForwardingHost()
    const plugin = defineProviderPlugin({
      id: 'provider-owned',
      providers: [],
      install: scoped => scoped.addService('exportMotionToVRMA', () => new Uint8Array(), 'addr:override'),
    })

    installProviderPlugins({ './plugin.ts': { default: plugin } }, host)

    expect(getProviderPluginServiceOwner('exportMotionToVRMA')).toBe('addr:override')
  })

  it('keeps the session getter live through the scoped host', () => {
    let sessionValue = 'first'
    const host = {
      addProviders() {},
      addService() {},
      get session() {
        return { current: () => sessionValue }
      },
    } as unknown as ProviderPluginHost<{ id: string }>
    let scopedHost: ProviderPluginHost<{ id: string }> | undefined
    const plugin = defineProviderPlugin<{ id: string }>({
      id: 'provider-live',
      providers: [],
      install: (scoped) => {
        scopedHost = scoped
      },
    })

    installProviderPlugins({ './plugin.ts': { default: plugin } }, host)
    sessionValue = 'second'

    // Read at access time, not snapshot time: withServiceOwner keeps the getter live.
    const session = scopedHost!.session as unknown as { current: () => string }
    expect(session.current()).toBe('second')
  })

  it('withdraw removes only that owner services', () => {
    resetProviderPluginServices()
    setProviderPluginService('embeddingSearchWorker', { worker: 'a' }, 'owner-a')
    setProviderPluginService('exportMotionToVRMA', () => new Uint8Array(), 'owner-b')
    setProviderPluginService('configureEmbeddingStatusSink', () => {}, 'owner-a')

    withdrawProviderPluginServices('owner-a')

    expect(getProviderPluginService('embeddingSearchWorker')).toBeUndefined()
    expect(getProviderPluginService('configureEmbeddingStatusSink')).toBeUndefined()
    expect(getProviderPluginService('exportMotionToVRMA')).toBeDefined()
    expect(getProviderPluginServiceOwner('exportMotionToVRMA')).toBe('owner-b')
  })

  it('does not withdraw a slot a later owner took over', () => {
    resetProviderPluginServices()
    setProviderPluginService('embeddingSearchWorker', { worker: 'first' }, 'owner-a')
    setProviderPluginService('embeddingSearchWorker', { worker: 'second' }, 'owner-b')

    withdrawProviderPluginServices('owner-a')

    // The second install owns the slot now; withdrawing the first must leave it intact.
    expect(getProviderPluginService('embeddingSearchWorker')).toEqual({ worker: 'second' })
    expect(getProviderPluginServiceOwner('embeddingSearchWorker')).toBe('owner-b')
  })

  it('defaults owner to app when none is given', () => {
    resetProviderPluginServices()
    setProviderPluginService('streamInputTranscription', () => {})

    expect(getProviderPluginServiceOwner('streamInputTranscription')).toBe('app')
  })
})
