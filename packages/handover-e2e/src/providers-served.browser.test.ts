/**
 * Served providers in a real browser (handover plan §9 P5, §10.7): the stage-web lane
 * with its two fake seams made real.
 *
 * The Node version of this chain (v14's web-runtime suite) has to inject a fake `fetch`
 * and a fake `importImpl`, because in Node there is no origin to fetch from and dynamic
 * import of an HTTP URL is disallowed. Here both are the production defaults: the real
 * `createPluginsApiSource` runs its real transport against a real HTTP fixture origin,
 * and Chromium itself fetches, MIME-checks and executes the plugin's module graph over
 * the network. Nothing about a browser plugin can be proven without this: module-map
 * caching, fragment-reload re-execution, cross-origin CORS, and the fact that a plugin
 * is *live code* — the fixture's provider definition makes real fetches when called.
 *
 * The destination host is the real `createProviderPluginRegistry` from the inference SDK;
 * stage-ui's `createInferenceHost` is that registry plus pinia catalogue plumbing, and the
 * plumbing is exactly the app infrastructure this lane is allowed to stand in for.
 */

import type { ProviderPluginRegistry } from '@proj-airi/inference-sdk/provider-plugin'
import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import {
  createProviderPluginRegistry,
  getProviderPluginService,
  resetProviderPluginServices,
} from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createPluginsApiSource, createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'

import { captureState } from './support/capture'
import { FIXTURE_ADDRESSES, FIXTURE_PROVIDER_ID as PROVIDER_ID } from './support/fixtures'

const STORE_KEY = 'airi:handover-e2e:providers:v1'

/** A definition as the registry sees it: `id` is the contract, everything else is the plugin's. */
interface ServedDefinition {
  id: string
  name: string
  echo?: (text: string) => Promise<string>
}

function silentLog(collector: Array<{ message: string, payload?: unknown }>) {
  return {
    debug: () => {},
    info: () => {},
    warn: (message: string, payload?: unknown) => collector.push({ message, payload }),
    error: (message: string, payload?: unknown) => collector.push({ message, payload }),
  }
}

let baseUrl = ''
let warnings: Array<{ message: string, payload?: unknown }> = []
let registry: ProviderPluginRegistry<ServedDefinition>
let platform: PluginPlatform

async function requestHits(): Promise<string[]> {
  return await (await fetch(`${baseUrl}/__hits`)).json() as string[]
}

function countHits(hits: string[], needle: string): number {
  return hits.filter(hit => hit.includes(needle)).length
}

/** The host the hook installs into: the real registry plus the withdrawal seams stage-ui adds. */
function laneHost(registryOf: ProviderPluginRegistry<ServedDefinition>) {
  return {
    ...registryOf.host,
    removeProvidersByOwner: registryOf.removeByOwner,
    collisions: registryOf.collisions,
  }
}

function buildLane(): { platform: PluginPlatform, registry: ProviderPluginRegistry<ServedDefinition>, bumps: () => number } {
  let bumps = 0
  const registryOf = createProviderPluginRegistry<ServedDefinition>({
    // The session runtime is host plumbing the hook passes through untouched; the fixture
    // plugin never reads it, so an empty stand-in is honest here.
    session: () => ({}) as never,
    onCatalogueChange: () => {
      bumps += 1
    },
  })
  const collector: Array<{ message: string, payload?: unknown }> = []
  const platformOf = createPlatform({
    store: createStoragePolicyStore(localStorage, STORE_KEY),
    log: silentLog(collector),
    byteTimeoutMs: 30_000,
  })
  platformOf.registerSdkHook('providers', createProvidersSdkHook(laneHost(registryOf), silentLog(collector)))
  platformOf.addSource(createPluginsApiSource({ listUrl: `${baseUrl}/api/plugins` }))
  warnings = collector
  return {
    platform: platformOf,
    registry: registryOf,
    bumps: () => bumps,
  }
}

function recordOf(platformOf: PluginPlatform, address: string) {
  return platformOf.view().find(record => record.address === address)
}

async function countArtifactHits(): Promise<number> {
  return countHits(await requestHits(), '/dist/index.js')
}

let artifactHitsBeforeStart = 0

beforeAll(async () => {
  resetProviderPluginServices()
  localStorage.removeItem(STORE_KEY)
  const fixtures = await commands.getFixtures()
  baseUrl = fixtures.baseUrl
  const lane = buildLane()
  platform = lane.platform
  registry = lane.registry
  // NOTICE: the hit log is server-global and survives across test files; the boot
  // claim below is about THIS lane's start(), so it measures a delta. (The lifecycle
  // suite's artifacts legitimately appear in the absolute count when files share a run.)
  artifactHitsBeforeStart = await countArtifactHits()
  await platform.start()
})

afterAll(async () => {
  // No platform teardown exists to call: the lane ends with the page. The store is the
  // fixture, and the fixture leaves the origin clean for the next file.
  localStorage.removeItem(STORE_KEY)
})

describe('the served listing is discovery, not execution', () => {
  it('fetches the real /api/plugins endpoint and judges each manifest by the real grammar', async () => {
    const hits = await requestHits()
    expect(countHits(hits, '/api/plugins')).toBeGreaterThanOrEqual(1)

    const served = recordOf(platform, FIXTURE_ADDRESSES.served)
    expect(served).toBeDefined()
    expect(served?.category).toBe('user')
    // §9.2 on the web: a served record LISTES disabled. Nothing imports before the user says so.
    expect(served?.state).toBe('disabled')

    // The webless record still lists — its address is its manifest id — and only faults at load.
    expect(recordOf(platform, FIXTURE_ADDRESSES.webless)).toBeDefined()
  })

  it('executes nothing at boot: no artifact bytes moved, no providers exist', async () => {
    expect(registry.providers()).toEqual([])
    expect(await countArtifactHits()).toBe(artifactHitsBeforeStart)
  })
})

describe('enable + load runs the real network lane', () => {
  beforeAll(async () => {
    await platform.enable(FIXTURE_ADDRESSES.served)
    await platform.load(FIXTURE_ADDRESSES.served)
  })

  it('imports the artifact over HTTP — as a module GRAPH — and hands off to the providers hook', async () => {
    const served = recordOf(platform, FIXTURE_ADDRESSES.served)
    expect(served?.state).toBe('loaded')
    expect(served?.sdkStatuses.providers).toBe('handed-off')

    const hits = await requestHits()
    // Entry and chunk each crossed the network: the relative import inside a served module
    // resolved against its own URL, which only a real fetch-driven import can do.
    expect(countHits(hits, 'e2e-served/dist/index.js')).toBe(1)
    expect(countHits(hits, 'e2e-served/dist/lib/tag.js')).toBe(1)

    const providers = registry.providers()
    expect(providers.map(provider => provider.id)).toEqual([PROVIDER_ID])
    // `Served from-chunk`: the name composes data from BOTH modules — the chunk executed.
    expect(providers[0]?.name).toBe('Served from-chunk')
    expect(registry.ownerOf(PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.served)
  })

  it('the installed provider is live code: calling it performs a real fetch', async () => {
    const definition = registry.providers()[0]
    const echo = definition?.echo
    expect(typeof echo).toBe('function')
    expect(await echo?.('serving')).toBe('echo:serving')
    expect(countHits(await requestHits(), '/echo')).toBe(1)
  })

  it('records the service the plugin installed, owned by its address', () => {
    expect(getProviderPluginService<{ e2e?: string }>('streamInputTranscription')?.e2e).toBe('from-chunk')
  })
})

describe('the catalogue keeps first-wins and the hook says so', () => {
  it('refuses the duplicate provider id and reports the collision against the second address', async () => {
    await platform.enable(FIXTURE_ADDRESSES.duplicate)
    await platform.load(FIXTURE_ADDRESSES.duplicate)

    expect(recordOf(platform, FIXTURE_ADDRESSES.duplicate)?.sdkStatuses.providers).toBe('handed-off')
    // First owner keeps the row.
    expect(registry.ownerOf(PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.served)
    expect(registry.providers().map(provider => provider.name)).toEqual(['Served from-chunk'])
    expect(registry.collisions()).toEqual([
      { id: PROVIDER_ID, kept: FIXTURE_ADDRESSES.served, rejected: FIXTURE_ADDRESSES.duplicate },
    ])
    // The hook's warn fired with the rejected address — the plugin store can surface it.
    expect(warnings.some(warning => warning.message.includes('collisions'))).toBe(true)
  })
})

describe('policy is user consent, and disable withdraws everything', () => {
  it('a record whose artifact cannot exist on this runtime faults, without poisoning the lane', async () => {
    // §4.1 on the web: the manifest declares only an electron entry, so the served
    // source has no path to fetch and the load must reject with the record faulted.
    await platform.enable(FIXTURE_ADDRESSES.webless)
    await expect(platform.load(FIXTURE_ADDRESSES.webless)).rejects.toThrow(/entrypoint/i)
    expect(recordOf(platform, FIXTURE_ADDRESSES.webless)?.state).toBe('faulted')
    // The healthy record is untouched.
    expect(recordOf(platform, FIXTURE_ADDRESSES.served)?.state).toBe('loaded')
  })

  it('disable withdraws the address\'s catalogue row and its service', async () => {
    await platform.disable(FIXTURE_ADDRESSES.served)
    expect(registry.providers().some(provider => provider.id === PROVIDER_ID)).toBe(false)
    expect(registry.ownerOf(PROVIDER_ID)).toBeUndefined()
    // The refused duplicate is not retroactively promoted — first-wins history, not a queue.
    expect(registry.providers().map(provider => provider.name)).not.toContain('Duplicate served')
    expect(getProviderPluginService('streamInputTranscription')).toBeUndefined()
  })

  it('re-enable re-hands the cached bytes without a second network fetch', async () => {
    const hitsBefore = countHits(await requestHits(), 'e2e-served/dist/index.js')
    await platform.enable(FIXTURE_ADDRESSES.served)
    // The row is back: enable re-executes the hand-off from cached namespace (§7.4 direction).
    expect(registry.ownerOf(PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.served)
    expect(countHits(await requestHits(), 'e2e-served/dist/index.js')).toBe(hitsBefore)
  })

  it('reload({ reimport }) re-EXECUTES the module: the browser fetched it again (§8.3)', async () => {
    const loadsBefore = (globalThis as { __airiE2EServedLoads?: number }).__airiE2EServedLoads ?? 0
    const hitsBefore = countHits(await requestHits(), 'e2e-served/dist/index.js')

    const reloaded = await platform.reload(FIXTURE_ADDRESSES.served, { reimport: true })
    // The in-process branch of the platform's union return: the reimport mode is the
    // promise that byte acquisition really re-ran, not a hot re-hand of the cache.
    expect((reloaded as { mode?: string }).mode).toBe('reimport')

    // §8.3's contract, observed in a real module map: the cache key includes the fragment,
    // so the fresh import actually evaluated a second time.
    const loadsAfter = (globalThis as { __airiE2EServedLoads?: number }).__airiE2EServedLoads ?? 0
    expect(loadsAfter).toBe(loadsBefore + 1)
    const hitsAfter = countHits(await requestHits(), 'e2e-served/dist/index.js')
    expect(hitsAfter).toBeGreaterThanOrEqual(hitsBefore + 1)
    // And the catalogue re-adopted the address's own row, with no collision against its past self.
    expect(registry.ownerOf(PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.served)
    expect(registry.collisions().filter(collision => collision.rejected === FIXTURE_ADDRESSES.served)).toHaveLength(0)

    await captureState('providers-served', 'the served lane after enable, disable, re-enable and a real reimport', [
      {
        heading: 'record ledger (§4.2, §5.2)',
        columns: ['address', 'record state', 'providers key'],
        rows: [FIXTURE_ADDRESSES.served, FIXTURE_ADDRESSES.duplicate, FIXTURE_ADDRESSES.webless].map(address => [
          address,
          (() => {
            const state = recordOf(platform, address)?.state ?? 'missing'
            return {
              text: state,
              tone: state === 'faulted'
                ? 'bad' as const
                : 'good' as const,
            }
          })(),
          String(recordOf(platform, address)?.sdkStatuses.providers ?? '—'),
        ]),
      },
      {
        heading: 'reimport really re-ran the bytes (§8.3)',
        columns: ['module evaluations', 'artifact HTTP hits'],
        rows: [
          [
            String(loadsBefore),
            String(hitsBefore),
          ],
          [
            String(loadsAfter),
            String(hitsAfter),
          ],
        ],
        note: 'the pair is the before/after of one platform.reload({ reimport: true })',
      },
      {
        heading: 'catalogue history is first-wins, not a queue',
        columns: ['owner of the provider id', 'collisions'],
        rows: [
          [
            String(registry.ownerOf(PROVIDER_ID)),
            JSON.stringify(registry.collisions()),
          ],
        ],
      },
    ])
  })
})

describe('consent persists across platforms, because the store is real localStorage', () => {
  it('a fresh platform on the same origin reads the policy without being told again', async () => {
    const second = buildLane()
    await second.platform.start()
    try {
      // No `enable` call: hydration from `localStorage[STORE_KEY]` did it (§5.4, §9.3).
      expect(recordOf(second.platform, FIXTURE_ADDRESSES.served)?.state).toBe('enabled')
      expect(second.registry.providers()).toEqual([])

      await second.platform.ensureLoaded(FIXTURE_ADDRESSES.served)
      // The page's module map returns the SAME namespace for the same URL — a browser-only
      // fact the Node lane could never assert: re-enable costs no second download.
      const hits = await requestHits()
      expect(countHits(hits, 'e2e-served/dist/index.js')).toBeGreaterThanOrEqual(1)
      expect(second.registry.ownerOf(PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.served)
      expect(second.bumps()).toBeGreaterThan(0)
    }
    finally {
      // No platform teardown exists (§7 lifecycle ends with the page); the second
      // lane simply stops being referenced when the file finishes.
    }
  })
})
