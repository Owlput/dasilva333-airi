/**
 * E2E-4 (handover plan §10.5): the `model-drivers` chain end to end — real
 * platform, real hook, real driver registry, real in-process renderer chain.
 * Node only: no Electron, no DOM. The fixture is a stub manifest wearing a
 * plugin record, so every refusal asserted below happens by the same code that
 * guards first-party rows: id mismatch, the missing pair, disable mirrors, D2
 * derived flags, and §8.3 reload re-creating the manager without touching enablement.
 */

import type { PluginPlatform, PolicyState, PolicyStore } from '@proj-airi/plugin-sdk/plugin-host'
import type { InProcessHost, InProcessWindow } from '@proj-airi/stage-renderer-sdk/testing'

import {
  bundledManifest,
  createBundledSource,
  createPlatform,
} from '@proj-airi/plugin-sdk/plugin-host'
import {
  CueKind,
  CueSource,
  ModelDriverEntryKind,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import {
  createInProcessHost,
  createStubDriverState,
  createStubManagerFactory,
  STUB_CAPABILITIES,
  STUB_DEMO_MODEL,
  STUB_MANIFEST,
  STUB_PROVIDER_SPECIFIER,
} from '@proj-airi/stage-renderer-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'

/** The fixture driver: a second stub identity, so the harness's own stub row stays a neighbour. */
const PLUGIN_DRIVER_ID = 'ai.moeru.airi.test.plugin'

function pluginNamespace(state = createStubDriverState(), counted?: { managers: number }) {
  const manifest = {
    ...STUB_MANIFEST,
    id: PLUGIN_DRIVER_ID,
    name: 'Plugin stub driver',
    driverVersion: '9.9.9',
    capabilities: {
      ...STUB_CAPABILITIES,
      cues: [...STUB_CAPABILITIES.cues],
    },
    entry: { manager: `${PLUGIN_DRIVER_ID}/manager` },
  }
  // The contribution's `createManager` IS the factory the registry invokes with its
  // handle (live2d's convention, §7.1) — counting calls is what §10.6 asserts on.
  // `driverId` makes the fixture answer as THIS driver, so the broker routes its own transactions.
  const factory = createStubManagerFactory({
    state,
    driverId: PLUGIN_DRIVER_ID,
    entries: {
      [ModelDriverEntryKind.PROVIDER]: { specifier: STUB_PROVIDER_SPECIFIER },
    },
  })
  return {
    manifest,
    createManager: async (handle: Parameters<typeof factory>[0]) => {
      if (counted)
        counted.managers += 1
      return factory(handle)
    },
  }
}

function memoryStore(initial: PolicyState | null = null): PolicyStore & { saved: PolicyState | null } {
  const store = {
    saved: null as PolicyState | null,
    load: async () => initial,
    save: async (state: PolicyState) => {
      store.saved = state
    },
  }
  return store
}

interface Lane {
  platform: PluginPlatform
  hook: ReturnType<typeof createDriversSdkHook>
  host: InProcessHost
  counted: { managers: number }
}

/** Platform starts (hand-offs buffer), THEN the host loads the table — production order (§7.2). */
async function startLane(options: { enabled?: boolean, store?: ReturnType<typeof memoryStore> } = {}): Promise<Lane> {
  const counted = { managers: 0 }
  const namespace = pluginNamespace(createStubDriverState(), counted)
  const hook = createDriversSdkHook({
    info: () => {},
    warn: () => {},
  })
  const platform = createPlatform({
    store: options.store ?? memoryStore(),
    log: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    },
  })
  platform.addSource(createBundledSource('bundled', [
    {
      manifest: bundledManifest({
        id: PLUGIN_DRIVER_ID,
        name: 'plugin-stub',
        sdkKeys: ['model-drivers'],
      }),
      load: async () => namespace,
    },
  ]))
  platform.registerSdkHook('model-drivers', hook.hook)
  await platform.start()
  // §5.4: the bundled record is discovered `enabled` but bytes-on-ask. The one-shot
  // table is the ask — production composes it the same way, below `registry.load`.
  if (options.enabled !== false)
    await platform.ensureLoaded(PLUGIN_DRIVER_ID)

  const host = await createInProcessHost({
    table: hook.tableEntries(),
  })
  hook.bind(host.service.registry)
  return { platform, hook, host, counted }
}

let host: InProcessHost | undefined

afterEach(async () => {
  await host?.close()
  host = undefined
})

/** `mountActing` (the SDK harness's helper), parameterized by driver id. */
async function mountActing(window: InProcessWindow, driverId: string) {
  const registered = await window.adapter.registerMount({
    driverId,
    surface: RendererMountSurfaceKind.ACTING,
    purpose: RendererMountPurpose.ACTING,
  })
  if (!registered.ok)
    throw new Error(`The host refused the mount: ${registered.reason}`)
  await window.adapter.setReadiness(registered.mountId, RendererMountReadinessState.MOUNTING)
  await window.adapter.ensureEntry(driverId)
  const session = window.session()
  if (!session)
    throw new Error('The provider entry did not create a session in this window')
  const mount = session.openMount({ surface: RendererMountSurfaceKind.ACTING, purpose: RendererMountPurpose.ACTING })
  mount.attach(registered.mountId)
  await window.adapter.setReadiness(registered.mountId, RendererMountReadinessState.READY_FOR_MODEL)
  return registered.mountId
}

describe('plugin-contributed driver runs the full chain (E2E-4, plan §10.5)', () => {
  it('contribution -> table -> load -> mount -> cue settled -> disable mirrors -> re-enable restores', async () => {
    const lane = await startLane()
    host = lane.host

    // The contribution landed, and the entry agrees with the manifest BY CONSTRUCTION.
    const entries = lane.hook.tableEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ driverId: PLUGIN_DRIVER_ID, managerSpecifier: `${PLUGIN_DRIVER_ID}/manager` })
    expect(lane.host.service.registry.isKnown(PLUGIN_DRIVER_ID)).toBe(true)
    expect(lane.host.service.registry.isEnabled(PLUGIN_DRIVER_ID)).toBe(true)

    const window = await lane.host.openWindow('w1')
    await mountActing(window, PLUGIN_DRIVER_ID)

    const sent = await window.adapter.cues.send({
      cues: [
        { kind: CueKind.LOAD, modelId: STUB_DEMO_MODEL.modelId, profileId: STUB_DEMO_MODEL.profileId },
      ],
      source: CueSource.USER,
      override: true,
      target: {
        modelDriverId: PLUGIN_DRIVER_ID,
        surface: RendererMountSurfaceKind.ACTING,
        purpose: RendererMountPurpose.ACTING,
      },
    })
    expect(sent.ok).toBe(true)
    if (!sent.ok)
      return
    const ack = await sent.value.settled
    expect(ack.ok && ack.value.handled).toBe(true)

    // §7.4: the platform disables, the registry flag FOLLOWS — and the derived write
    // lands in the state snapshot the host persists.
    await lane.platform.disable(PLUGIN_DRIVER_ID)
    expect(lane.host.service.registry.isEnabled(PLUGIN_DRIVER_ID)).toBe(false)
    await lane.host.scheduler.advance(1_000) // the state.json debounce is manual in the harness
    if (!lane.host.snapshot())
      throw new Error('the host never wrote a state snapshot')
    expect(lane.host.snapshot()?.enabled[PLUGIN_DRIVER_ID]).toBe(false)

    // A mount now refuses: the driver is declared, not enabled.
    const window2 = await lane.host.openWindow('w2')
    const refused = await window2.adapter.registerMount({
      driverId: PLUGIN_DRIVER_ID,
      surface: RendererMountSurfaceKind.ACTING,
      purpose: RendererMountPurpose.ACTING,
    })
    expect(refused.ok).toBe(false)

    // Re-enable hands off again; the re-installed contribution flips the derived flag back.
    await lane.platform.enable(PLUGIN_DRIVER_ID)
    expect(lane.host.service.registry.isEnabled(PLUGIN_DRIVER_ID)).toBe(true)
    await mountActing(window2, PLUGIN_DRIVER_ID)
  })

  it('reload is hot for bundled: manager re-created, enablement untouched (§8.3, §10.6)', async () => {
    const lane = await startLane()
    host = lane.host
    const window = await lane.host.openWindow('w1')
    await mountActing(window, PLUGIN_DRIVER_ID)
    const before = lane.counted.managers

    await lane.platform.reload(PLUGIN_DRIVER_ID, { reimport: false })

    // The pair re-hand-off took the existing-cell branch: release + re-create (§10.6 driver key).
    expect(lane.counted.managers).toBe(before + 1)
    expect(lane.host.service.registry.isEnabled(PLUGIN_DRIVER_ID)).toBe(true)
    expect(lane.hook.tableEntries()).toHaveLength(1) // no duplicate rows from the reload
  })

  it('derived enablement follows the platform, never the reverse (D2, §7.4)', async () => {
    const lane = await startLane()
    host = lane.host
    // Simulate the drift §7.4 forbids but must survive: something wrote the registry
    // flag behind the hook's back while the platform policy still says ENABLED.
    await lane.host.service.registry.setEnabled(PLUGIN_DRIVER_ID, false)
    await lane.hook.reconcile((address) => {
      const record = lane.platform.view().find(entry => entry.address === address)
      return !!record && lane.platform.policy.isAllowed(address, record.category)
    })
    expect(lane.host.service.registry.isEnabled(PLUGIN_DRIVER_ID)).toBe(true)

    // The other direction needs no repair pass: the platform's disable event itself
    // mirrored the flag off (test 1), and a record with no contribution has no row in
    // the one-shot table next boot — the stale `state.json` entry dies with the load.
    await lane.platform.disable(PLUGIN_DRIVER_ID)
    expect(lane.hook.tableEntries()).toHaveLength(0)
    expect(lane.host.service.registry.isEnabled(PLUGIN_DRIVER_ID)).toBe(false)
  })
})

describe('hand-off negatives: refused, by the same code (E2E-4)', () => {
  it('a namespace without the pair never contributes (§7.1)', async () => {
    const lane = await startLane({ enabled: false })
    await expect(lane.hook.hook.onHandoffInProcess(
      { note: 'no manifest, no createManager' },
      { address: 'ai.moeru.airi.test.junk', id: null },
    )).rejects.toThrow(/hands off no \{ manifest, createManager \} pair/)
    expect(lane.hook.tableEntries()).toHaveLength(0)
  })

  it('plugin id != driver id faults the hand-off (§8.2)', async () => {
    const lane = await startLane({ enabled: false })
    await expect(lane.hook.hook.onHandoffInProcess(
      pluginNamespace(),
      { address: 'ai.moeru.airi.test.other', id: 'ai.moeru.airi.test.other' },
    )).rejects.toThrow(/carries driver id/)
    expect(lane.hook.tableEntries()).toHaveLength(0)
  })

  it('two records cannot own one driver id', async () => {
    const lane = await startLane({ enabled: false })
    await lane.hook.hook.onHandoffInProcess(pluginNamespace(), { address: 'first', id: PLUGIN_DRIVER_ID })
    await expect(lane.hook.hook.onHandoffInProcess(
      pluginNamespace(),
      { address: 'second', id: PLUGIN_DRIVER_ID },
    )).rejects.toThrow(/already contributed/)
  })

  it('a contract revision the host does not speak is refused at load, not at hand-off (§10.5)', async () => {
    const lane = await startLane({ enabled: false })
    const stale = pluginNamespace()
    stale.manifest.contractVersion = { major: 99, minor: 0, patch: 0 }
    await lane.hook.hook.onHandoffInProcess(stale, { address: 'kit:stale', id: PLUGIN_DRIVER_ID })
    host = await createInProcessHost({
      table: lane.hook.tableEntries(),
    })
    // `registry.load` swallowed the bad row exactly as it swallows a bad first-party row.
    expect(host.service.registry.isKnown(PLUGIN_DRIVER_ID)).toBe(false)
    // And it is not half-present: the contributed id never became known at all.
    expect(host.snapshot()?.enabled[PLUGIN_DRIVER_ID] ?? false).toBe(false)
  })
})
