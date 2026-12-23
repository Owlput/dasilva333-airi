/**
 * Unit proof for the destination hook (§6.1/§6.3/§6.4/§7.2 at the SDK seam):
 * installation ownership, the api-pin throw, collision reporting, bridge install
 * with close-on-disable, all against the REAL registry — the hook is shared by
 * every host now, so its guarantees are tested once, here.
 */

import type { ProvidersHookLog } from './provider-sdk-hook'

import { describe, expect, it } from 'vitest'

import { contributing, createScriptedSession } from './bridge-testkit'
import { createProviderPluginRegistry, defineProviderPlugin } from './provider-plugin'
import { createProvidersSdkHook } from './provider-sdk-hook'

function fakeLog() {
  const calls: Array<{ level: string, message: string, fields?: Record<string, unknown> }> = []
  const log: ProvidersHookLog = {
    info: (message, fields) => calls.push({ level: 'info', message, fields }),
    warn: (message, fields) => calls.push({ level: 'warn', message, fields }),
  }
  return { log, calls }
}

function createHost() {
  const registry = createProviderPluginRegistry<{ id: string }>({
    session: {
      sessionId: () => undefined,
    },
  })
  const host = Object.assign(registry.host, {
    removeProvidersByOwner: registry.removeByOwner,
    collisions: registry.collisions,
  })
  return { registry, host }
}

describe('providers sdk hook (§6.1, §6.3)', () => {
  it('installs the handed-off namespace owned by the record address', async () => {
    const { registry, host } = createHost()
    const { log } = fakeLog()
    const hook = createProvidersSdkHook(host, log)
    const plugin = defineProviderPlugin({
      id: 'alpha',
      providers: [
        { id: 'alpha-chat' },
      ],
    })

    hook.onHandoffInProcess({ default: plugin }, { address: 'ai.moeru.alpha' })

    expect(registry.providers().map(p => p.id)).toEqual(['alpha-chat'])
    expect(registry.ownerOf('alpha-chat')).toBe('ai.moeru.alpha')
  })

  it('throws on a namespace with no contribution and on a foreign apiVersion', async () => {
    const { registry, host } = createHost()
    const { log } = fakeLog()
    const hook = createProvidersSdkHook(host, log)

    expect(() => hook.onHandoffInProcess({ note: 'empty' }, { address: 'a.b' })).toThrow(/no ProviderPlugin/)
    expect(() => hook.onHandoffInProcess(
      {
        default: {
          apiVersion: 99,
          id: 'stale',
          providers: [
            { id: 'poison' },
          ],
        },
      },
      { address: 'a.b' },
    )).toThrow(/api 99/)
    expect(registry.providers()).toEqual([])
  })

  it('a refused duplicate surfaces as a collision warning, the winner keeps the id (§6.4)', async () => {
    const { registry, host } = createHost()
    const { log, calls } = fakeLog()
    const hook = createProvidersSdkHook(host, log)
    const make = (id: string) => defineProviderPlugin({
      id,
      providers: [
        { id: 'shared-chat' },
      ],
    })

    hook.onHandoffInProcess({
      default: make('first'),
    }, { address: 'a.first' })
    hook.onHandoffInProcess({
      default: make('second'),
    }, { address: 'a.second' })

    expect(registry.ownerOf('shared-chat')).toBe('a.first')
    const warned = calls.find(call => call.level === 'warn')
    expect(warned?.fields).toMatchObject({
      address: 'a.second',
      ids: ['shared-chat'],
    })
  })

  it('installs a bridge contribution and disable closes the RPC, withdrawing by address (§6.3, §7.2)', async () => {
    const { registry, host } = createHost()
    const { log, calls } = fakeLog()
    const hook = createProvidersSdkHook(host, log)
    const { session, listenerCount } = createScriptedSession(contributing([
      {
        id: 'remote-chat',
        name: 'Remote',
        tasks: ['chat-completion'],
        fields: {
          apiKey: { control: 'text', labelKey: 'k' },
        },
        models: [],
      },
    ]))

    await hook.onHandoffBridge(session, { address: 'com.airi.remote' })
    expect(registry.ownerOf('remote-chat')).toBe('com.airi.remote')
    expect(listenerCount()).toBeGreaterThan(0)

    hook.onDisable({ address: 'com.airi.remote' })
    expect(registry.providers()).toEqual([])
    expect(listenerCount()).toBe(0)
    expect(calls.some(call => call.level === 'info' && /withdrawn/.test(call.message))).toBe(true)
  })
})
