/**
 * §10.1 conformance kit suites: the SAME battery runs the in-process lane (the
 * real first-party installer + registry, `defineProviderPlugin` shape) and the
 * bridge lane (real `installBridgeProviders` over the scripted peer), plus two
 * sabotage lanes proving the kit is not vacuous — a destination that violates
 * it must fail, or the kit tests nothing.
 */

import type { RemoteProvider } from './bridge-testkit'
import type { ProviderConformanceHarness } from './provider-conformance'
import type { ProviderPlugin } from './provider-plugin'

import { describe, expect, it } from 'vitest'

import { createScriptedSession, descriptorOf, listResponder } from './bridge-testkit'
import { assertProviderContribution } from './provider-conformance'
import { createProviderPluginRegistry, defineProviderPlugin, installProviderPlugin } from './provider-plugin'
import { installBridgeProviders, PROVIDERS_BRIDGE_API } from './provider-plugin-bridge'

function createInProcessHarness(): ProviderConformanceHarness & { registry: ReturnType<typeof createProviderPluginRegistry<{ id: string }>> } {
  const registry = createProviderPluginRegistry<{ id: string }>({
    session: {
      sessionId: () => undefined,
    },
  })
  return {
    registry,
    providers: registry.providers,
    ownerOf: registry.ownerOf,
    install: (address, payload) => {
      const plugin = (payload as { default?: ProviderPlugin<{ id: string }> }).default
      if (plugin) {
        installProviderPlugin(plugin, registry.host, address)
      }
    },
    disable: (address) => {
      registry.removeByOwner(address)
    },
    valid: ids => ({
      default: defineProviderPlugin({
        id: `conf-plugin-${ids[0]}`,
        providers: ids.map(id => ({ id })),
      }),
    }),
    junk: () => ({ note: 'no plugin here' }),
    staleApi: () => ({
      default: {
        apiVersion: 99,
        id: 'conf-stale',
        providers: [
          { id: 'conf-poison' },
        ],
      },
    }),
  }
}

function createBridgeHarness(): ProviderConformanceHarness {
  const registry = createProviderPluginRegistry<RemoteProvider>({
    session: {
      sessionId: () => undefined,
    },
  })
  const open = new Map<string, Array<{ close: () => void }>>()
  const track = (address: string, rpc: { close: () => void }) => {
    const bucket = open.get(address)
    if (bucket) {
      bucket.push(rpc)
    }
    else {
      open.set(address, [rpc])
    }
  }
  return {
    providers: registry.providers,
    ownerOf: registry.ownerOf,
    install: async (address, payload) => {
      const { session } = createScriptedSession(listResponder(payload))
      const { rpc } = await installBridgeProviders({
        session,
        address,
        host: registry.host,
        rpcOptions: { requestTimeoutMs: 50 },
      })
      track(address, rpc)
    },
    disable: async (address) => {
      for (const rpc of open.get(address) ?? []) {
        rpc.close()
      }
      open.delete(address)
      registry.removeByOwner(address)
    },
    valid: ids => ({
      apiVersion: PROVIDERS_BRIDGE_API,
      providers: ids.map(id => descriptorOf({ id })),
    }),
    junk: () => ({ note: 'junk list' }),
    staleApi: () => ({
      apiVersion: 99,
      providers: [
        descriptorOf({ id: 'conf-poison' }),
      ],
    }),
    hanging: async () => {
      const { session } = createScriptedSession(() => {})
      await installBridgeProviders({
        session,
        address: 'conf-hang',
        host: registry.host,
        rpcOptions: { requestTimeoutMs: 20 },
      })
    },
  }
}

describe('providers conformance kit (§10.1)', () => {
  it('the in-process lane passes', async () => {
    await assertProviderContribution(createInProcessHarness())
  })

  it('the bridge lane passes', async () => {
    await assertProviderContribution(createBridgeHarness())
  })

  it('a destination that lets junk land fails the kit', async () => {
    const base = createInProcessHarness()
    const sabotaged: ProviderConformanceHarness = {
      ...base,
      install: (address, payload) => {
        base.install(address, payload)
        if ((payload as { note?: string }).note) {
          base.registry.host.addProviders([
            { id: 'forced-in' },
          ], address)
        }
      },
    }
    await expect(assertProviderContribution(sabotaged)).rejects.toThrow(/conformance.*junk payload/)
  })

  it('a destination whose disable does not withdraw fails the kit', async () => {
    const base = createInProcessHarness()
    await expect(assertProviderContribution({
      ...base,
      disable: () => {},
    })).rejects.toThrow(/conformance.*withdraw/)
  })
})
