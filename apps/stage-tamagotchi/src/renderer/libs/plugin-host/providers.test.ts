/**
 * E2E-1 + E2E-5 (handover plan §10.2): the bundled provider chain end to end, and the
 * reload semantics — run on the real platform against the real destination registry and
 * the real app hook. Node only: no Electron, no DOM. Fixtures stand in for the plugin
 * modules so the assertions are deterministic; §5.4's "no bytes at boot" is asserted too.
 */

import type { BundledPluginEntry, SdkHook } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import {
  createProviderPluginRegistry,
  defineProviderPlugin,
  getProviderPluginService,
  resetProviderPluginServices,
} from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { bundledManifest, createBundledSource, createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { afterEach, describe, expect, it } from 'vitest'

interface HookEvent {
  kind: 'handoff' | 'disable'
  reason: string | null
  address: string
}

function createTestDestination() {
  const registry = createProviderPluginRegistry<{ id: string }>({ session: {} })
  const host = Object.assign(registry.host, {
    removeProvidersByOwner: registry.removeByOwner,
    ownerOf: registry.ownerOf,
    collisions: registry.collisions,
  }) as InferenceHost

  const events: HookEvent[] = []
  const real = createProvidersSdkHook(host, {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  })
  const hook: SdkHook = {
    handoffTimeoutMs: real.handoffTimeoutMs,
    disableTimeoutMs: real.disableTimeoutMs,
    onHandoffInProcess: async (namespace, info) => {
      events.push({ kind: 'handoff', reason: info.reason, address: info.address })
      return real.onHandoffInProcess!(namespace, info)
    },
    onDisable: async (info) => {
      events.push({ kind: 'disable', reason: info.reason, address: info.address })
      return real.onDisable!(info)
    },
  }

  return { host, registry, hook, events }
}

function pluginNamespace(
  id: string,
  providerIds: string[],
  service?: [name: 'embeddingSearchWorker' | 'embeddingSearchWorker', impl: unknown],
) {
  const plugin = defineProviderPlugin<{ id: string }>({
    id,
    providers: providerIds.map(pid => ({ id: pid })),
    install: service
      ? scoped => scoped.addService(service[0], service[1])
      : undefined,
  })
  return { default: plugin }
}

function bundledEntry(id: string, load: () => Promise<unknown>): BundledPluginEntry {
  return {
    manifest: bundledManifest({
      id: `ai.moeru.${id}`,
      name: id,
      sdkKeys: ['providers'],
    }),
    load,
  }
}

async function startTestPlatform(entries: BundledPluginEntry[], hook: SdkHook) {
  const platform = createPlatform({ store: null })
  platform.addSource(createBundledSource('test-bundled', entries))
  await platform.registerSdkHook('providers', hook)
  await platform.start()
  return platform
}

describe('bundled provider chain end to end (plan E2E-1, §6.2)', () => {
  afterEach(() => resetProviderPluginServices())

  it('discovers bundled records enabled-but-not-loaded (§5.4), then installs on the ask', async () => {
    let loads = 0
    const { registry, hook } = createTestDestination()
    const platform = await startTestPlatform([
      bundledEntry('alpha', async () => {
        loads++
        return pluginNamespace('provider-alpha', ['alpha-chat'], [
          'embeddingSearchWorker',
          { worker: 'alpha' },
        ])
      }),
    ], hook)

    const record = platform.view().find(entry => entry.address === 'ai.moeru.alpha')
    expect(record?.category).toBe('bundled')
    expect(record?.state).toBe('enabled') // enabled by default, bytes not fetched
    expect(loads).toBe(0)
    expect(registry.providers()).toEqual([])

    await platform.ensureLoaded('ai.moeru.alpha')

    const loaded = platform.view().find(entry => entry.address === 'ai.moeru.alpha')
    expect(loads).toBe(1)
    expect(loaded?.state).toBe('loaded')
    expect(loaded?.sdkStatuses.providers).toBe(SdkStatus.HandedOff)
    expect(registry.providers().map(p => p.id)).toEqual(['alpha-chat'])
    expect(registry.ownerOf('alpha-chat')).toBe('ai.moeru.alpha')
    expect(getProviderPluginService('embeddingSearchWorker')).toEqual({ worker: 'alpha' })
  })

  it('a refused duplicate id is reported as a collision; unique ids still land (§6.4)', async () => {
    const { registry, hook } = createTestDestination()
    const platform = await startTestPlatform([
      bundledEntry('first', async () => pluginNamespace('provider-first', ['shared', 'only-first'])),
      bundledEntry('second', async () => pluginNamespace('provider-second', ['shared', 'only-second'])),
    ], hook)

    await platform.ensureLoaded('ai.moeru.first')
    await platform.ensureLoaded('ai.moeru.second')

    expect(registry.ownerOf('shared')).toBe('ai.moeru.first')
    expect(registry.ownerOf('only-second')).toBe('ai.moeru.second')
    expect(registry.collisions()).toEqual([
      { id: 'shared', kept: 'ai.moeru.first', rejected: 'ai.moeru.second' },
    ])
  })

  it('disable withdraws the record\'s contributions; re-enable re-hands the cached namespace (§7.2, §6.1)', async () => {
    let loads = 0
    const { registry, hook } = createTestDestination()
    const platform = await startTestPlatform([
      bundledEntry('alpha', async () => {
        loads++
        return pluginNamespace('provider-alpha', ['alpha-chat'], [
          'embeddingSearchWorker',
          () => new Uint8Array(1),
        ])
      }),
      bundledEntry('beta', async () => pluginNamespace('provider-beta', ['beta-chat'])),
    ], hook)

    await platform.ensureLoaded('ai.moeru.alpha')
    await platform.ensureLoaded('ai.moeru.beta')

    await platform.disable('ai.moeru.alpha')

    expect(registry.providers().map(p => p.id)).toEqual(['beta-chat'])
    expect(getProviderPluginService('embeddingSearchWorker')).toBeUndefined()
    expect(registry.ownerOf('alpha-chat')).toBeUndefined()
    expect(loads).toBe(1)

    await platform.enable('ai.moeru.alpha')

    // Re-enable re-hands the CACHED namespace: no new byte acquisition (§7.2).
    expect(loads).toBe(1)
    expect(registry.ownerOf('alpha-chat')).toBe('ai.moeru.alpha')
    expect(getProviderPluginService('embeddingSearchWorker')).toBeDefined()
  })

  it('a namespace with no ProviderPlugin fails the SDK status, not the record (§5.2, §7.5)', async () => {
    const { hook } = createTestDestination()
    const platform = await startTestPlatform([
      bundledEntry('empty', async () => ({ note: 'no plugin here' })),
    ], hook)

    await expect(platform.ensureLoaded('ai.moeru.empty')).resolves.toBeDefined()

    const record = platform.view().find(entry => entry.address === 'ai.moeru.empty')
    expect(record?.state).toBe('loaded')
    expect(record?.sdkStatuses.providers).toBe(SdkStatus.Failed)
  })

  it('a grammar-invalid manifest is listed invalid and never loads (§4.2)', async () => {
    const { hook } = createTestDestination()
    const platform = createPlatform({ store: null })
    platform.addSource(createBundledSource('test-bundled', [
      {
        manifest: {
          ...bundledManifest({
            id: 'ai.moeru.broken',
            name: 'broken',
            sdkKeys: ['providers'],
          }),
          version: 'not-semver',
        },
        load: async () => pluginNamespace('broken', []),
      },
    ]))
    await platform.registerSdkHook('providers', hook)
    await platform.start()

    expect(platform.view().find(entry => entry.address === 'ai.moeru.broken')?.state).toBe('invalid')
    await expect(platform.load('ai.moeru.broken')).rejects.toThrow(/bytes never load/)
  })
})

describe('reload re-runs the platform half (plan E2E-5, §8.3)', () => {
  afterEach(() => resetProviderPluginServices())

  it('hot reload: disable(reason reload) then hand-off(reason reload), no byte re-acquisition', async () => {
    let loads = 0
    const { registry, hook, events } = createTestDestination()
    const platform = await startTestPlatform([
      bundledEntry('alpha', async () => {
        loads++
        return pluginNamespace('provider-alpha', ['alpha-chat'], [
          'embeddingSearchWorker',
          { worker: 'v1' },
        ])
      }),
    ], hook)

    await platform.ensureLoaded('ai.moeru.alpha')
    events.length = 0

    const result = await platform.reload('ai.moeru.alpha')

    if (typeof result === 'boolean') {
      throw new TypeError('reload of a loaded record must answer with a receipt')
    }
    expect(result.mode).toBe('hot')
    expect(loads).toBe(1) // hot path never re-acquires bytes
    expect(events.map(event => [event.kind, event.reason])).toEqual([
      ['disable', 'reload'],
      ['handoff', 'reload'],
    ])
    // The catalogue survived the cycle exactly once, still owned by the record.
    expect(registry.providers().map(p => p.id)).toEqual(['alpha-chat'])
    expect(registry.ownerOf('alpha-chat')).toBe('ai.moeru.alpha')
  })

  it('reimport reload re-acquires and re-hands the fresh namespace', async () => {
    let loads = 0
    const { registry, hook, events } = createTestDestination()
    const platform = await startTestPlatform([
      {
        manifest: bundledManifest({
          id: 'ai.moeru.alpha',
          name: 'alpha',
          sdkKeys: ['providers'],
        }),
        load: async () => {
          loads++
          return pluginNamespace('provider-alpha', ['alpha-chat'])
        },
      },
    ], hook)

    await platform.ensureLoaded('ai.moeru.alpha')
    events.length = 0

    const result = await platform.reload('ai.moeru.alpha', { reimport: true })

    if (typeof result === 'boolean') {
      throw new TypeError('reimport reload of a loaded record must answer with a receipt')
    }
    expect(result.mode).toBe('reimport')
    expect(loads).toBe(2) // the reimport ask reached the byte handle
    expect(events.map(event => [event.kind, event.reason])).toEqual([
      ['disable', 'reload'],
      ['handoff', 'reload'],
    ])
    expect(registry.providers().map(p => p.id)).toEqual(['alpha-chat'])
  })

  it('reload faults only the record when the re-acquired entry throws; SDK sees reload-failed (§8.3, §7.5)', async () => {
    let attempt = 0
    const { hook, events } = createTestDestination()
    const platform = await startTestPlatform([
      bundledEntry('flaky', async () => {
        attempt++
        if (attempt > 1) {
          throw new Error('chunk gone')
        }
        return pluginNamespace('provider-flaky', ['flaky-chat'])
      }),
    ], hook)

    await platform.ensureLoaded('ai.moeru.flaky')
    events.length = 0

    await expect(platform.reload('ai.moeru.flaky', { reimport: true })).rejects.toThrow('chunk gone')

    const record = platform.view().find(entry => entry.address === 'ai.moeru.flaky')
    expect(record?.state).toBe('faulted')
    // Teardown rode the reload-failed disable (§8.3): the SDK session is disposed.
    expect(record?.sdkStatuses.providers).toBe(SdkStatus.Disposed)
  })
})

// The two first-party provider plugin modules import cleanly under Node, so the real
// chain is proven end to end and not only with fixtures. engines.ts is deliberately
// excluded: it pulls WebGPU/onnxruntime, which the earlier sorted-glob path also loaded
// lazily per-feature, never at this catalogue seam.
describe('real first-party provider modules through the chain (plan E2E-1, §9)', () => {
  afterEach(() => resetProviderPluginServices())

  it('installs both, local owning the overlap, with no duplicate ids in the catalogue', async () => {
    const { registry, hook } = createTestDestination()
    const platform = await startTestPlatform([
      {
        manifest: bundledManifest({
          id: 'ai.moeru.provider-local',
          name: 'provider-local',
          sdkKeys: ['providers'],
        }),
        load: async () => await import('../../../../../../plugins/provider-local/src/plugin'),
      },
      {
        manifest: bundledManifest({
          id: 'ai.moeru.provider-online',
          name: 'provider-online',
          sdkKeys: ['providers'],
        }),
        load: async () => await import('../../../../../../plugins/provider-online/src/plugin'),
      },
    ], hook)

    await platform.ensureLoaded('ai.moeru.provider-local')
    await platform.ensureLoaded('ai.moeru.provider-online')

    expect(platform.view().every(entry => entry.sdkStatuses.providers === SdkStatus.HandedOff)).toBe(true)

    const ids = registry.providers().map(p => p.id)
    // No duplicate id survives — the destination deduplicates by first-wins.
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThan(80)

    // Both records own entries, and every overlap went to the record installed first.
    const owners = new Set(ids.map(id => registry.ownerOf(id)))
    expect(owners.has('ai.moeru.provider-local')).toBe(true)
    expect(owners.has('ai.moeru.provider-online')).toBe(true)
    expect(registry.collisions().every(c => c.kept === 'ai.moeru.provider-local' && c.rejected === 'ai.moeru.provider-online')).toBe(true)
  }, 30_000)
})
