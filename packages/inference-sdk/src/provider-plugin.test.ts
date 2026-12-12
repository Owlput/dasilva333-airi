import type { ProviderPluginHost } from './provider-plugin'

import { describe, expect, it } from 'vitest'

import {
  defineProviderPlugin,
  getProviderPluginService,
  installProviderPlugins,
  isProviderPlugin,
  PROVIDER_PLUGIN_API,
  providerPluginsOf,
  pullProviderPlugins,
  requireProviderPluginService,
  resetProviderPluginServices,
  setProviderPluginService,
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
