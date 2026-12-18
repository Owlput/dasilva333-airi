/**
 * The lifecycle edge cases on the served lane, in a real browser (handover plan §4.2, §4.5,
 * §5.2, §7.2, §8.3 — the web half of the E2E-2/E2E-2b matrix).
 *
 * The served suite proves the happy chain over real HTTP; this one proves what only
 * HTTP can prove honestly: a malformed manifest arriving from a server that lied, two
 * slugs resolving to one address, bytes that stall, bytes served under the wrong MIME
 * (Chromium's own module rejection, not a Node stand-in), a record whose folder vanishes
 * mid-session, and a duplicate hook key faulting every plugin that declared it. The
 * fixture server answers `/api/plugins?full=1` with the extended cast (see
 * `src/support/fixture-server.ts`), and `?full` is why the base lane's listing assertions
 * stay untouched.
 *
 * `byteTimeoutMs` is 1000 here on purpose — the slow fixture stalls 2500 ms. Same-origin
 * loopback fetches of a few hundred bytes finish far under a second even when the dev
 * server cold-transforms them, so one short budget faults only the stalled fixture.
 */

import type { ProviderPluginRegistry } from '@proj-airi/inference-sdk/provider-plugin'
import type { PluginPlatform, SdkHook } from '@proj-airi/plugin-sdk/plugin-host'

import { createProviderPluginRegistry, resetProviderPluginServices } from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { bundledManifest, createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createPluginsApiSource, createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'

import { captureState } from './support/capture'
import { FIXTURE_ADDRESSES, FIXTURE_EXTENDED_PROVIDER_ID } from './support/fixtures'

const STORE_KEY = 'airi:handover-e2e:lifecycle:v1'
const WIRING_STORE_KEY = 'airi:handover-e2e:lifecycle:v2'

interface ListedDefinition {
  id: string
}

interface HookEvent {
  kind: 'handoff' | 'disable'
  reason: string | null
  address: string
}

const quiet = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

let baseUrl = ''
let platform: PluginPlatform
let registry: ProviderPluginRegistry<ListedDefinition>
const events: HookEvent[] = []

function laneHost(registryOf: ProviderPluginRegistry<ListedDefinition>) {
  return {
    ...registryOf.host,
    removeProvidersByOwner: registryOf.removeByOwner,
    ownerOf: registryOf.ownerOf,
    collisions: registryOf.collisions,
  }
}

/** The real hook, wrapped so the reload event ordering (§8.3) is visible. */
function tracedHook(registryOf: ProviderPluginRegistry<ListedDefinition>, eventsOf: HookEvent[]): SdkHook {
  const real = createProvidersSdkHook(laneHost(registryOf) as never, quiet)
  return {
    handoffTimeoutMs: real.handoffTimeoutMs,
    disableTimeoutMs: real.disableTimeoutMs,
    onHandoffInProcess: async (namespace, info) => {
      eventsOf.push({ kind: 'handoff', reason: info.reason, address: info.address })
      return real.onHandoffInProcess!(namespace, info)
    },
    onDisable: async (info) => {
      eventsOf.push({ kind: 'disable', reason: info.reason, address: info.address })
      return real.onDisable!(info)
    },
  }
}

function record(address: string) {
  return platform.view().find(entry => entry.address === address)
}

async function countHits(needle: string): Promise<number> {
  const hits = await (await fetch(`${baseUrl}/__hits`)).json() as string[]
  return hits.filter(hit => hit.includes(needle)).length
}

beforeAll(async () => {
  const fixtures = await commands.getFixtures()
  baseUrl = fixtures.baseUrl

  registry = createProviderPluginRegistry<ListedDefinition>({
    session: () => ({}) as never,
    onCatalogueChange: () => {},
  })
  platform = createPlatform({
    store: createStoragePolicyStore(localStorage, STORE_KEY),
    log: quiet,
    byteTimeoutMs: 1_000,
  })
  platform.addSource(createPluginsApiSource({
    listUrl: `${baseUrl}/api/plugins?full=1`,
    // NOTICE: the default artifact URL is `listUrl`-prefixed, which would bake the query
    // into every module path; the real host addresses artifacts under the clean route
    // (apps/server: `/api/plugins/<slug>/<rel>`), so the source is pointed at it exactly.
    artifactUrl: (slug, relpath) => `${baseUrl}/api/plugins/${encodeURIComponent(slug)}/${relpath}`,
  }))
  await platform.registerSdkHook('providers', tracedHook(registry, events))
  await platform.start()
})

afterAll(async () => {
  // Return the listing to its full truth for whichever file runs next.
  await fetch(`${baseUrl}/__unhide?slug=e2e-extended`)
  localStorage.removeItem(STORE_KEY)
  localStorage.removeItem(WIRING_STORE_KEY)
  resetProviderPluginServices()
})

describe('discovery without trust (§4.2, §4.5, §5.2)', () => {
  it('a served record starts disabled, and nothing executed (§7.1 first sight)', () => {
    const entry = record(FIXTURE_ADDRESSES.extended)
    expect(entry?.category).toBe('user')
    expect(entry?.state).toBe('disabled')
    expect(registry.providers()).toEqual([])
  })

  it('the base listing is a strict subset of the extended one (lane isolation)', async () => {
    const base = await (await fetch(`${baseUrl}/api/plugins`)).json() as { plugins: Array<{ slug: string }> }
    const full = await (await fetch(`${baseUrl}/api/plugins?full=1`)).json() as { plugins: Array<{ slug: string }> }
    expect(base.plugins.map(plugin => plugin.slug)).toEqual(['e2e-served', 'e2e-duplicate', 'e2e-webless'])
    expect(full.plugins.length).toBeGreaterThan(base.plugins.length)
  })

  it('a grammar-invalid manifest lists `invalid` and never loads, even served by a host that vouched for it (§4.2)', async () => {
    // The server normally filters these; this fixture proves the client does not trust that.
    const entry = record(FIXTURE_ADDRESSES.invalid)
    expect(entry?.state).toBe('invalid')
    expect(entry?.validation.reasons.join(' ')).toMatch(/version|grammar|semver/i)
    await expect(platform.load(FIXTURE_ADDRESSES.invalid)).rejects.toThrow()
    expect(await platform.ensureLoaded(FIXTURE_ADDRESSES.invalid)).toBe(null)
  })

  it('two slugs with one manifest id: both quarantine, the condition clears only by fixing sources (§4.5)', async () => {
    const collided = platform.view().filter(entry => entry.address === FIXTURE_ADDRESSES.collided)
    expect(collided).toHaveLength(2)
    for (const entry of collided)
      expect(entry.state).toBe('invalid')
    await expect(platform.load(FIXTURE_ADDRESSES.collided)).rejects.toThrow()
  })
})

describe('enablement, hand-off and reload over the served bytes', () => {
  it('enable + ask hands off the real module graph, then hot reload re-hands without a second fetch (§5.4, §8.3)', async () => {
    // NOTICE: DELTA count — the fixture hit log is global to the node server and other
    // lane files (devtools) fetch the same artifacts before this test runs.
    const entryHitsBefore = await countHits('e2e-extended/dist/index.js')
    await platform.enable(FIXTURE_ADDRESSES.extended)
    await platform.ensureLoaded(FIXTURE_ADDRESSES.extended)

    expect(record(FIXTURE_ADDRESSES.extended)?.state).toBe('loaded')
    expect(record(FIXTURE_ADDRESSES.extended)?.sdkStatuses.providers).toBe('handed-off')
    expect(registry.providers().map(definition => definition.id)).toContain(FIXTURE_EXTENDED_PROVIDER_ID)
    expect(registry.ownerOf(FIXTURE_EXTENDED_PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.extended)
    expect(await countHits('e2e-extended/dist/index.js')).toBe(entryHitsBefore + 1)

    // Plugin FUNCTION, not just installation: the definition the served module installed
    // really runs — its own code, its own fetch, against the fixture endpoint. JSON path
    // proves the completion parse and the config-carried key; the SSE path proves the
    // plugin's streaming consumer, chunk for chunk.
    interface PluginClient { generate: (prompt: string, options?: { stream?: boolean }) => Promise<Record<string, unknown>> }
    interface PluginDefinition { createProvider?: (config: Record<string, unknown>) => PluginClient }
    const definition = registry.providers().find(definition => definition.id === FIXTURE_EXTENDED_PROVIDER_ID) as unknown as PluginDefinition
    expect(typeof definition.createProvider).toBe('function')
    const client = definition.createProvider!({ apiKey: 'e2e-key', baseUrl: `${baseUrl}/v1/` })
    const completion = await client.generate('hello owl') as { choices: Array<{ message: { content: string } }>, e2e_auth?: string }
    expect(completion.choices[0].message.content).toBe('owl put the avatar to sleep')
    expect(completion.e2e_auth).toBe('Bearer e2e-key')
    const streamed = await client.generate('hello owl', { stream: true }) as { text: string, chunks: number, auth: string }
    expect(streamed.text).toBe('owl put the avatar to sleep')
    expect(streamed.chunks).toBeGreaterThanOrEqual(4)
    expect(streamed.auth).toBe('Bearer e2e-key')

    events.length = 0
    const receipt = await platform.reload(FIXTURE_ADDRESSES.extended)
    if (typeof receipt === 'boolean')
      throw new TypeError('reload of a loaded record must answer with a receipt')
    expect(receipt.mode).toBe('hot')
    // The §8.3 event pair rode the real hook, and the page's module map meant no refetch.
    expect(events.map(event => [event.kind, event.reason])).toEqual([
      ['disable', 'reload'],
      ['handoff', 'reload'],
    ])
    expect(await countHits('e2e-extended/dist/index.js')).toBe(entryHitsBefore + 1)
    expect(registry.ownerOf(FIXTURE_EXTENDED_PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.extended)
  })

  it('a declared key with no registered hook is `unfulfilled-SDK`; the known key still lands (§4.2, §5.2)', async () => {
    await platform.enable(FIXTURE_ADDRESSES.extra)
    await platform.ensureLoaded(FIXTURE_ADDRESSES.extra)

    const entry = record(FIXTURE_ADDRESSES.extra)
    expect(entry?.state).toBe('loaded')
    expect(entry?.sdkStatuses.providers).toBe('handed-off')
    expect(entry?.sdkStatuses['ai.e2e.unknown-sdk']).toBe('unfulfilled-SDK')
    expect(registry.providers().map(definition => definition.id)).toContain('e2e-extra-chat')
  })
})

describe('transport faults are contained per record (§5.2, §5.5)', () => {
  it('bytes that stall past the budget fault the LOAD, not the page', async () => {
    await platform.enable(FIXTURE_ADDRESSES.slow)
    await expect(platform.ensureLoaded(FIXTURE_ADDRESSES.slow)).rejects.toThrow(/timed out/)

    const entry = record(FIXTURE_ADDRESSES.slow)
    expect(entry?.state).toBe('faulted')
    expect(entry?.faultKind).toBe('runtime')
    // Containment: the healthy record rode the same platform through the stall.
    expect(record(FIXTURE_ADDRESSES.extended)?.state).toBe('loaded')
  })

  it('bytes served under a non-JS MIME fail `import()` outright — no half-execution (E2E-2b)', async () => {
    await platform.enable(FIXTURE_ADDRESSES.wrongMime)
    await expect(platform.ensureLoaded(FIXTURE_ADDRESSES.wrongMime)).rejects.toThrow()

    const entry = record(FIXTURE_ADDRESSES.wrongMime)
    expect(entry?.state).toBe('faulted')
    expect(entry?.faultKind).toBe('runtime')
    // The refused module never handed anything off — a half-executed plugin would show a status.
    expect(entry?.sdkStatuses.providers).toBeUndefined()
    // The refused module never installed anything at the destination.
    expect(registry.ownerOf('e2e-extended-chat')).toBe(FIXTURE_ADDRESSES.extended)
  })
})

describe('disappearance and reappearance (§7.2)', () => {
  it('a vanished listing entry sweeps to terminal fault, withdraws, and forgets policy', async () => {
    // The folder went away (served equivalent: list membership).
    await fetch(`${baseUrl}/__hide?slug=e2e-extended`)
    await platform.discover()
    const removed = await platform.checkSources()
    expect(removed).toContain(FIXTURE_ADDRESSES.extended)

    const entry = record(FIXTURE_ADDRESSES.extended)
    expect(entry?.state).toBe('faulted')
    expect(entry?.faultKind).toBe('terminal')
    // The session disposed through the real hook: its provider is gone from the catalogue.
    expect(registry.providers().map(definition => definition.id)).not.toContain(FIXTURE_EXTENDED_PROVIDER_ID)
    // Terminal fault is the documented non-user removal: the persisted enablement was discarded.
    const stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as { enabled?: string[] }
    expect(stored.enabled ?? []).not.toContain(FIXTURE_ADDRESSES.extended)
  })

  it('reappearance is FRESH discovery: category default, not the old enablement (§7.1)', async () => {
    await fetch(`${baseUrl}/__unhide?slug=e2e-extended`)
    await platform.discover()

    const entry = record(FIXTURE_ADDRESSES.extended)
    expect(entry?.state).toBe('disabled') // the §7.1 law: new discovery, default for the category
    expect(entry?.faultKind).toBeNull()

    // It can be enabled again through the normal path; nothing about the old session leaks.
    await platform.enable(FIXTURE_ADDRESSES.extended)
    await platform.ensureLoaded(FIXTURE_ADDRESSES.extended)
    expect(record(FIXTURE_ADDRESSES.extended)?.sdkStatuses.providers).toBe('handed-off')
    expect(registry.ownerOf(FIXTURE_EXTENDED_PROVIDER_ID)).toBe(FIXTURE_ADDRESSES.extended)

    // Human view of the whole negative cast, as the platform currently sees it.
    const stateTone = (state: string): 'good' | 'bad' | 'warn' | 'muted' => state === 'loaded' || state === 'enabled'
      ? 'good'
      : state === 'faulted'
        ? 'bad'
        : state === 'invalid'
          ? 'warn'
          : 'muted'
    await captureState('platform-lifecycle states', 'the served negative cast after every §4/§5/§7 case has run its course', [
      {
        heading: 'Registry view (fixture addresses, real records)',
        columns: [
          'address',
          'category',
          'state',
          'fault kind',
          'SDK statuses',
        ],
        rows: platform.view()
          .filter(entry => Object.values(FIXTURE_ADDRESSES).includes(entry.address))
          .map(entry => [
            entry.address,
            { text: entry.category, tone: 'muted' as const },
            {
              text: entry.state,
              tone: stateTone(entry.state),
            },
            {
              text: entry.faultKind ?? '—',
              tone: entry.faultKind ? 'bad' as const : 'muted' as const,
            },
            Object.entries(entry.sdkStatuses).map(([key, status]) => `${key}=${status}`).join(' ') || '—',
          ]),
        note: 'e2e-slow faulted on byteTimeoutMs, e2e-wrongmime on Chromium\'s module-MIME refusal, e2e-invalid on grammar, e2e-collide twice on the shared address; e2e-extra carries an `unfulfilled-SDK` key alongside a handed-off `providers`.',
      },
    ])
  })
})

describe('the wiring fault is a platform-level condition (§5.2)', () => {
  it('a duplicate hook key faults every declaring record, and fixing the wiring restores them', async () => {
    // A lane of its own: wiring faults must not touch the records above.
    const innerRegistry = createProviderPluginRegistry<ListedDefinition>({
      session: () => ({}) as never,
      onCatalogueChange: () => {},
    })
    const inner = createPlatform({
      store: createStoragePolicyStore(localStorage, WIRING_STORE_KEY),
      log: quiet,
    })
    inner.addSource(createBundledSource('wiring-test', [
      {
        manifest: bundledManifest({
          id: 'ai.moeru.airi.e2e-wired',
          name: 'e2e-wired',
          sdkKeys: ['providers'],
        }),
        load: async () => ({
          default: {
            apiVersion: 1,
            id: 'ai.moeru.airi.e2e-wired',
            providers: [
              {
                id: 'e2e-wired-chat',
                name: 'Wired',
                tasks: ['chat'],
              },
            ],
          },
        }),
      },
    ]))
    await inner.registerSdkHook('providers', tracedHook(innerRegistry, []))
    await inner.start()
    await inner.ensureLoaded('ai.moeru.airi.e2e-wired')
    expect(inner.view().find(entry => entry.address === 'ai.moeru.airi.e2e-wired')?.state).toBe('loaded')

    // The duplicate registration: `collided` answers true and the fault lands (§5.2 —
    // no partial hand-off, persisted enablement untouched).
    const second = createProvidersSdkHook(laneHost(innerRegistry) as never, quiet)
    const collision = await inner.registerSdkHook('providers', second)
    expect(collision.collided).toBe(true)

    const faulted = inner.view().find(entry => entry.address === 'ai.moeru.airi.e2e-wired')
    expect(faulted?.state).toBe('faulted')
    expect(faulted?.faultKind).toBe('wiring')
    expect(faulted?.sdkStatuses.providers).not.toBe('handed-off')

    await captureState('platform-lifecycle wiring', 'the wiring fault at its peak: duplicate `providers` hook key', [
      {
        heading: 'Declaring record while the duplicate is registered',
        columns: [
          'address',
          'state',
          'fault kind',
          'providers status',
          'persisted enablement',
        ],
        rows: [
          [
            'ai.moeru.airi.e2e-wired',
            { text: faulted?.state ?? '?', tone: 'bad' },
            { text: faulted?.faultKind ?? '?', tone: 'bad' },
            {
              text: String(faulted?.sdkStatuses.providers ?? '—'),
              tone: 'warn',
            },
            { text: 'untouched (§5.2)', tone: 'info' },
          ],
        ],
        note: 'the next assertions unregister the duplicate and show the record loadable again — the condition is platform-level and fully reversible.',
      },
    ])

    // Removing the duplicate clears the condition; the record is loadable again (§5.6 retry law).
    inner.unregisterSdkHook('providers', second)
    const restored = inner.view().find(entry => entry.address === 'ai.moeru.airi.e2e-wired')
    expect(restored?.state).not.toBe('faulted')
    await inner.ensureLoaded('ai.moeru.airi.e2e-wired')
    expect(inner.view().find(entry => entry.address === 'ai.moeru.airi.e2e-wired')?.state).toBe('loaded')
    expect(innerRegistry.providers().map(definition => definition.id)).toContain('e2e-wired-chat')
  })
})
