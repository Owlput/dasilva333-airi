/**
 * The renderer adapter against a fake host: identity, settlement buffering, entries, storage, pointer and prompts.
 */
import type { CueAck, CueEnvelopeInput, CueWithdrawalReport } from '../contract/cues'
import type { HostLogger, HostServices, ModelPromptPublication, RendererPointerEvent } from '../contract/host-services'
import type { DriverInfo } from '../contract/references'
import type { ContractResult, ModelDriverId } from '../contract/shared'
import type { HostClient, ModelDriverHostState, ModelDriverSubmitAck } from './client'
import type { DriverProviderModule } from './loaders'
import type { WindowStorage } from './storage'

import { describe, expect, it } from 'vitest'

import { CueKind, CueSource } from '../contract/cues'
import { RendererPointerPhase } from '../contract/host-services'
import { DriverStatus } from '../contract/references'
import { ModelDriverEntryKind } from '../contract/registry'
import { ContractFailureCode, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '../contract/shared'
import { createModelDriverAdapter } from './adapter'

const DRIVER_ID: ModelDriverId = 'ai.moeru.airi.test.adapter'
const PROVIDER_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#testProvider'
const RELOADED_PROVIDER_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#testProviderReloaded'
const MOUNT_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#testMount'
const PANELS_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#testPanels'
const PICKER_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#testPicker'
const IMPORT_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#testImport'
const UNKNOWN_SPECIFIER = '@proj-airi/stage-renderer-sdk/host#notInThisBuild'

const SURFACE = RendererMountSurfaceKind.ACTING
const PURPOSE = RendererMountPurpose.ACTING

/**
 * The window's primitives: a map, plus a recorder for prompt publications.
 */
function createMemoryWindowStorage() {
  const map = new Map<string, unknown>()
  const published: unknown[] = []

  const store: WindowStorage = {
    async get<T>(key: string) {
      return map.get(key) as T | undefined
    },
    async set(key, value) {
      map.set(key, value)
    },
    async getBytes(key) {
      const value = map.get(key)
      return value instanceof Uint8Array
        ? value
        : undefined
    },
    async setBytes(key, bytes) {
      map.set(key, bytes)
    },
    async remove(key) {
      map.delete(key)
    },
    async keys(prefix = '') {
      return [
        ...map.keys(),
      ].filter(key => key.startsWith(prefix)).sort()
    },
  }

  return { map, published, store }
}

/**
 * A driver module speaking one message, `{ type: 'call', id, method: 'list-models' }`, answered through `send`.
 */
function createProviderModule() {
  const started: Array<{ driverId: ModelDriverId, services: HostServices }> = []
  const disposed: ModelDriverId[] = []
  const resolutions: Array<{ driverId: ModelDriverId, publication: ModelPromptPublication }> = []
  const conflicts: Array<ModelPromptPublication | undefined> = []

  const module: DriverProviderModule = {
    startProviderEntry(options) {
      started.push({ driverId: options.driverId, services: options.services })
      options.services.prompt.onResolution((publication) => {
        resolutions.push({ driverId: options.driverId, publication })
        return { ok: true, value: undefined }
      })
      options.services.prompt.promptConflict?.((publication) => {
        conflicts.push(publication)
      })

      return {
        dispose() {
          disposed.push(options.driverId)
        },
        onMessage(message) {
          const call = message as { type?: unknown, id?: unknown, method?: unknown } | null
          if (call?.type !== 'call' || typeof call.id !== 'number')
            return

          options.send({
            type: 'result',
            id: call.id,
            value: call.method === 'list-models'
              ? [
                  {
                    modelDriverId: DRIVER_ID,
                    modelId: 'model_fixture',
                    profileId: 'profile_fixture',
                    name: 'Fixture model',
                  },
                ]
              : null,
          })
        },
      }
    },
  }

  return {
    module,
    started,
    disposed,
    resolutions,
    conflicts,
  }
}

const HOST_STATE: ModelDriverHostState = {
  drivers: [
{
  driverId: DRIVER_ID,
  name: 'Test Driver',
  version: '0.1.0',
  status: DriverStatus.ENABLED,
  hasManager: true,
} satisfies DriverInfo,
  ],
  rows: {},
  rowsUpdatedAt: {},
  rejections: [],
  legacyRetention: {},
  backgroundWindowStarted: false,
}

function ack(handled: boolean, nonce = 1): ContractResult<CueAck> {
  return {
    ok: true,
    value: {
      nonce,
      modelDriverId: DRIVER_ID,
      handled,
      results: [],
    },
  }
}

/**
 * The host as the adapter sees it: calls are recorded, a settlement is pushed, and the window answers entries.
 */
function createFakeHost(options: {
  settleAtAccept?: boolean
  settleOnPush?: boolean
  refuseReadiness?: boolean
  /** Refuse the unregister, as a host does when the window has already gone. */
  failUnregister?: boolean
  /** Refuse the enable flag write, as a host does while it is shutting down. */
  failSetEnabled?: boolean
  /** Override what the manager answers for one entry kind; `null` means "this driver ships none". */
  entrypoints?: Partial<Record<ModelDriverEntryKind, string | null>>
} = {}) {
  const managerMessages: unknown[] = []
  const calls = {
    identify: 0,
    registerMount: [] as Array<{ driverId: string, surface: RendererMountSurfaceKind, purpose: RendererMountPurpose }>,
    readiness: [] as RendererMountReadinessState[],
    submitCue: [] as CueEnvelopeInput[],
    managerMessages,
    entryResults: [] as Array<{ requestId: string, error?: { code: string, message: string } }>,
    promptResolutions: [] as Array<{ driverId: string, publication: ModelPromptPublication }>,
  }

  let mounts = 0
  let nonces = 0
  const settledHandlers = new Set<(settlement: { nonce: number, result: ContractResult<CueAck> }) => void>()
  const openEntryHandlers = new Set<(request: { requestId: string, driverId: string, specifier: string }) => void>()
  const managerMessageHandlers = new Set<(payload: { driverId: string, message: unknown }) => void>()
  const promptResolutionHandlers = new Set<(payload: { driverId: ModelDriverId, publication: ModelPromptPublication }) => void>()

  const client: HostClient = {
    async identify() {
      calls.identify += 1
      return { windowId: 'w7' }
    },

    async registerMount(request) {
      calls.registerMount.push(request)
      mounts += 1
      return { ok: true, mountId: `mount_${mounts}` }
    },

    async unregisterMount() {
      if (options.failUnregister) {
        return {
          ok: false,
          error: { code: ContractFailureCode.INTERNAL, message: 'the window that owned the mount is gone' },
        }
      }
      return { ok: true, value: undefined }
    },

    async reportReadiness(request) {
      calls.readiness.push(request.readiness)
      if (options.refuseReadiness) {
        return {
          ok: false,
          error: { code: 'invalid-readiness-transition' as never, message: 'not reachable from unmounted' },
        }
      }
      return { ok: true, value: undefined }
    },

    async withdrawCues() {
      return {
        ok: true,
        value: { kind: 'abort', count: 0, results: [] } as CueWithdrawalReport,
      }
    },

    async resolveEntrypoint(request) {
      const declared = options.entrypoints?.[request.kind]
      if (declared === null)
        return { ok: true, value: null }
      if (declared !== undefined) {
        return {
          ok: true,
          value: { specifier: declared },
        }
      }

      switch (request.kind) {
        case ModelDriverEntryKind.MOUNT:
          return {
            ok: true,
            value: { specifier: MOUNT_SPECIFIER },
          }
        case ModelDriverEntryKind.PANELS:
          return {
            ok: true,
            value: { specifier: PANELS_SPECIFIER },
          }
        case ModelDriverEntryKind.PICKER:
          return {
            ok: true,
            value: { specifier: PICKER_SPECIFIER },
          }
        case ModelDriverEntryKind.IMPORT:
          return {
            ok: true,
            value: { specifier: IMPORT_SPECIFIER },
          }
        default:
          return {
            ok: true,
            value: { specifier: PROVIDER_SPECIFIER },
          }
      }
    },

    async hostState() {
      return HOST_STATE
    },

    async pullRows() {
      return { ok: true, value: [] }
    },

    async setEnabled() {
      if (options.failSetEnabled) {
        return {
          ok: false,
          error: { code: ContractFailureCode.INTERNAL, message: 'the host is shutting down' },
        }
      }
      return { ok: true, value: undefined }
    },

    async submitCue(request) {
      calls.submitCue.push(request.envelope)
      nonces += 1
      const settledImmediately = options.settleAtAccept
        ? ack(false, nonces)
        : undefined
      const submitted: ModelDriverSubmitAck = {
        nonce: nonces,
        ...(settledImmediately
          ? { settledImmediately }
          : {}),
      }

      // A settlement that arrives while `submitCue` is still returning must be kept.
      if (options.settleOnPush) {
        for (const handler of [...settledHandlers]) {
          handler({
            nonce: nonces,
            result: ack(true, nonces),
          })
        }
      }

      return { ok: true, value: submitted }
    },

    async sendManagerMessage(payload) {
      calls.managerMessages.push(payload.message)
      return { ok: true, value: undefined }
    },

    async sendEntryResult(payload) {
      calls.entryResults.push(payload)
      return { ok: true, value: undefined }
    },

    async deliverPromptResolution(payload) {
      calls.promptResolutions.push(payload)
      const handlers = [...promptResolutionHandlers]
      for (const handler of handlers)
        handler(payload)
      return {
        ok: true,
        value: { delivered: handlers.length },
      }
    },

    onCueSettled(handler) {
      settledHandlers.add(handler)
      return () => settledHandlers.delete(handler)
    },

    onOpenEntry(handler) {
      openEntryHandlers.add(handler)
      return () => openEntryHandlers.delete(handler)
    },

    onManagerMessage(handler) {
      managerMessageHandlers.add(handler)
      return () => managerMessageHandlers.delete(handler)
    },

    onPromptResolution(handler) {
      promptResolutionHandlers.add(handler)
      return () => promptResolutionHandlers.delete(handler)
    },
  }

  return {
    client,
    calls,
    settle(nonce: number, handled = true) {
      for (const handler of [...settledHandlers]) {
        handler({
          nonce,
          result: ack(handled),
        })
      }
    },
    openEntry(requestId: string) {
      for (const handler of [...openEntryHandlers])
        handler({ requestId, driverId: DRIVER_ID, specifier: PROVIDER_SPECIFIER })
    },
    managerMessage(message: unknown) {
      for (const handler of [...managerMessageHandlers])
        handler({ driverId: DRIVER_ID, message })
    },
    promptResolution(driverId: ModelDriverId, publication: ModelPromptPublication) {
      for (const handler of [...promptResolutionHandlers])
        handler({ driverId, publication })
    },
  }
}

async function createAdapter(options: Parameters<typeof createFakeHost>[0] = {}, logger?: HostLogger) {
  const host = createFakeHost(options)
  const driver = createProviderModule()
  const memory = createMemoryWindowStorage()
  // The renderer entries a driver ships; the components are opaque because only the module matters.
  const mountComponent = { name: 'TestMount' }
  const pickerComponent = { name: 'TestPicker' }
  const panels = [
    {
      id: 'test-panel',
      label: 'Test panel',
      component: async () => ({
        default: { name: 'TestPanel' },
      }),
    },
  ]
  const importEntry = {
    probe: async () => ({
      ok: true as const,
      value: {
        confidence: 1,
        parts: [],
        confirmImport: async () => ({
          ok: true as const,
          value: { entries: [] },
        }),
      },
    }),
  }

  const adapter = await createModelDriverAdapter({
    client: host.client,
    storage: memory.store,
    ...(logger
      ? { logger }
      : {}),
    prompts: {
      async publish(publication) {
        memory.published.push(publication)
        return { ok: true, value: undefined }
      },
    },
    loaders: {
      resolve: (kind, specifier) => {
        if (kind === ModelDriverEntryKind.PROVIDER && (specifier === PROVIDER_SPECIFIER || specifier === RELOADED_PROVIDER_SPECIFIER))
          return async () => driver.module
        if (kind === ModelDriverEntryKind.MOUNT && specifier === MOUNT_SPECIFIER)
          return async () => ({ default: mountComponent as never })
        if (kind === ModelDriverEntryKind.PANELS && specifier === PANELS_SPECIFIER) {
          return async () => ({
            declarations: () => panels as never,
          })
        }
        if (kind === ModelDriverEntryKind.PICKER && specifier === PICKER_SPECIFIER)
          return async () => ({ default: pickerComponent as never })
        if (kind === ModelDriverEntryKind.IMPORT && specifier === IMPORT_SPECIFIER) {
          return async () => ({
            createImportEntry: () => importEntry,
          })
        }
        return undefined
      },
      specifiers: (kind) => {
        switch (kind) {
          case ModelDriverEntryKind.PROVIDER: return [PROVIDER_SPECIFIER]
          case ModelDriverEntryKind.MOUNT: return [MOUNT_SPECIFIER]
          case ModelDriverEntryKind.PANELS: return [PANELS_SPECIFIER]
          case ModelDriverEntryKind.PICKER: return [PICKER_SPECIFIER]
          case ModelDriverEntryKind.IMPORT: return [IMPORT_SPECIFIER]
        }
      },
    },
  })
  return {
    memory,
    host,
    adapter,
    driver,
    mountComponent,
    pickerComponent,
    panels,
    importEntry,
  }
}

function envelope(): CueEnvelopeInput {
  return {
    cues: [
      { kind: CueKind.LOAD, modelId: 'model_fixture', profileId: 'profile_fixture' },
    ],
    source: CueSource.USER,
    override: true,
    target: { modelDriverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE },
  }
}

describe('model driver adapter', () => {
  it('asks the host for its identity once, however often it is asked', async () => {
    const { host, adapter } = await createAdapter()

    expect(await adapter.windowId()).toBe('w7')
    expect(await adapter.windowId()).toBe('w7')
    expect(host.calls.identify).toBe(1)
  })

  it('mints model and profile identities itself, and never repeats one', async () => {
    const { adapter } = await createAdapter()

    const firstModel = adapter.mintModelId()
    const firstProfile = adapter.mintProfileId()
    expect(firstModel).toMatch(/^model_/)
    expect(firstProfile).toMatch(/^profile_/)

    // Synchronous, like the contract's authority: a commit is built in one step, never awaited for an id.
    const modelIds = new Set([
      firstModel,
      adapter.mintModelId(),
      adapter.mintModelId(),
    ])
    const profileIds = new Set([
      firstProfile,
      adapter.mintProfileId(),
    ])
    expect(modelIds.size).toBe(3)
    expect(profileIds.size).toBe(2)
    expect(firstModel === firstProfile).toBe(false)
  })

  it('registers a mount and keeps the id the host issued', async () => {
    const { host, adapter } = await createAdapter()

    const registered = await adapter.registerMount({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })

    expect(registered).toEqual({ ok: true, mountId: 'mount_1' })
    expect(host.calls.registerMount).toEqual([
      { driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE },
    ])
  })

  it('walks readiness and reports a refused step instead of claiming success', async () => {
    const { host, adapter } = await createAdapter({ refuseReadiness: true })
    const registered = await adapter.registerMount({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })
    if (!registered.ok)
      throw new Error('the host refused the mount')

    const result = await adapter.setReadiness(registered.mountId, RendererMountReadinessState.MOUNTING)

    expect(host.calls.readiness).toEqual([RendererMountReadinessState.MOUNTING])
    expect(result.ok).toBe(false)
  })

  it('sends a cue, keeps the host nonce, and settles on the pushed event', async () => {
    const { host, adapter } = await createAdapter()

    const receipt = await adapter.cues.send(envelope())
    if (!receipt.ok)
      throw new Error(`the host refused the cue: ${receipt.error.message}`)

    // The correlation value is the host's: the renderer never mints one.
    expect(receipt.value.nonce).toBe(1)
    expect(host.calls.submitCue).toEqual([
      envelope(),
    ])

    host.settle(1)
    expect(await receipt.value.settled).toEqual(ack(true))
  })

  it('keeps a settlement that arrived before the caller could attach', async () => {
    const { adapter } = await createAdapter({ settleOnPush: true })

    const receipt = await adapter.cues.send(envelope())
    if (!receipt.ok)
      throw new Error('the host refused the cue')

    expect(await receipt.value.settled).toEqual(ack(true))
  })

  it('uses the settlement the host decided at acceptance, without waiting for another', async () => {
    const { adapter } = await createAdapter({ settleAtAccept: true })

    const receipt = await adapter.cues.send(envelope())
    if (!receipt.ok)
      throw new Error('the host refused the cue')

    expect(await receipt.value.settled).toEqual(ack(false))
  })

  it('starts the driver entry once, and answers a repeated host request without restarting it', async () => {
    const { host, adapter, driver } = await createAdapter()

    const first = await adapter.ensureEntry(DRIVER_ID)
    const second = await adapter.ensureEntry(DRIVER_ID)
    expect(first.ok && second.ok).toBe(true)
    expect(adapter.entries().size).toBe(1)
    expect(driver.started).toHaveLength(1)

    // The host asks for an entry it can already reach: answer it, don't replace the half owning this window's mounts.
    host.openEntry('entry_1')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(host.calls.entryResults).toEqual([
      { requestId: 'entry_1' },
    ])
    expect(adapter.entries().size).toBe(1)
    expect(driver.started).toHaveLength(1)
  })

  it('disposes and restarts a provider entry when the manager resolves a different URL', async () => {
    const entrypoints: Partial<Record<ModelDriverEntryKind, string>> = {
      [ModelDriverEntryKind.PROVIDER]: PROVIDER_SPECIFIER,
    }
    const { adapter, driver } = await createAdapter({ entrypoints })

    await adapter.ensureEntry(DRIVER_ID)
    await adapter.ensureEntry(DRIVER_ID)
    expect(driver.started).toHaveLength(1)

    entrypoints[ModelDriverEntryKind.PROVIDER] = RELOADED_PROVIDER_SPECIFIER
    await adapter.ensureEntry(DRIVER_ID)

    expect(driver.disposed).toEqual([DRIVER_ID])
    expect(driver.started).toHaveLength(2)
    expect(adapter.entries().size).toBe(1)
  })

  it('carries the manager channel into the running entry and back out', async () => {
    const { host, adapter } = await createAdapter()
    await adapter.ensureEntry(DRIVER_ID)

    host.managerMessage({ type: 'call', id: 1, method: 'list-models' })
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(host.calls.managerMessages).toEqual([
      {
        type: 'result',
        id: 1,
        value: [
          expect.objectContaining({ modelId: 'model_fixture', profileId: 'profile_fixture' }),
        ],
      },
    ])
  })

  it('composes one namespace per driver from the window primitives', async () => {
    const { memory, adapter, driver } = await createAdapter()
    const second: ModelDriverId = 'ai.moeru.airi.test.adapter.second'

    await adapter.ensureEntry(DRIVER_ID)
    await adapter.ensureEntry(second)

    const firstStorage = driver.started.find(entry => entry.driverId === DRIVER_ID)?.services.storage
    const secondStorage = driver.started.find(entry => entry.driverId === second)?.services.storage
    if (!firstStorage || !secondStorage)
      throw new Error('both entries should have started')

    await firstStorage.set('settings', { volume: 0.5 })

    // The same key in another namespace is a different key, and `keys()` sees only its own root.
    expect(await firstStorage.get('settings')).toEqual({ volume: 0.5 })
    expect(await secondStorage.get('settings')).toBeUndefined()
    expect(await secondStorage.keys()).toEqual([])

    expect(await adapter.storageFor(DRIVER_ID).get('settings')).toEqual({ volume: 0.5 })

    // What the embedder gave the adapter is primitives: the composed path is the adapter's doing.
    expect([
      ...memory.map.keys(),
    ]).toEqual([`airi-driver.${DRIVER_ID}.settings`])
  })

  it('hands a resolved publication back to the driver that owns it', async () => {
    const { host, adapter, driver } = await createAdapter()
    await adapter.ensureEntry(DRIVER_ID)

    const publication: ModelPromptPublication = {
      modelDriverId: DRIVER_ID,
      modelId: 'model_fixture',
      profileId: 'profile_fixture',
      text: 'Resolved by the user.',
      tokens: ['happy'],
      version: 7,
      publishedAt: 1_000,
    }

    host.promptResolution(DRIVER_ID, publication)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(driver.resolutions).toEqual([
      { driverId: DRIVER_ID, publication },
    ])

    // A resolution for a driver this window does not run is dropped, not an error.
    host.promptResolution('ai.moeru.airi.test.adapter.absent', publication)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(driver.resolutions).toHaveLength(1)
  })

  it('imports the mount, panels, picker and import entries the manager named', async () => {
    const { adapter, mountComponent, pickerComponent, panels, importEntry } = await createAdapter()

    const mount = await adapter.mountComponent({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })
    expect(mount.ok).toBe(true)
    if (mount.ok)
      expect(mount.value).toBe(mountComponent as never)

    const loadedPanels = await adapter.loadEntryModule({ driverId: DRIVER_ID, kind: ModelDriverEntryKind.PANELS })
    expect(loadedPanels.ok).toBe(true)
    if (loadedPanels.ok) {
      const panelsModule = loadedPanels.value as { declarations: () => unknown }
      expect(await panelsModule.declarations()).toEqual(panels as never)
    }

    const picker = await adapter.pickerComponent(DRIVER_ID)
    expect(picker.ok).toBe(true)
    if (picker.ok)
      expect(picker.value).toBe(pickerComponent as never)

    const importEntryResult = await adapter.importEntry(DRIVER_ID)
    expect(importEntryResult.ok).toBe(true)
    if (importEntryResult.ok)
      expect(importEntryResult.value).toBe(importEntry as never)
  })

  it('builds the import entry with the same container the provider would be activated with', async () => {
    const { adapter } = await createAdapter()
    expect(adapter.servicesFor(DRIVER_ID)).toBeUndefined()

    const entry = await adapter.importEntry(DRIVER_ID)
    expect(entry.ok).toBe(true)
    if (entry.ok)
      expect(typeof entry.value?.probe).toBe('function')

    expect(adapter.servicesFor(DRIVER_ID)?.modelDriverId).toBe(DRIVER_ID)
  })

  it('treats "this driver ships no such entry" as a value, not a failure', async () => {
    const { adapter } = await createAdapter({
      entrypoints: {
        [ModelDriverEntryKind.MOUNT]: null,
        [ModelDriverEntryKind.PICKER]: null,
        [ModelDriverEntryKind.IMPORT]: null,
      },
    })

    const mount = await adapter.mountComponent({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })
    expect(mount).toEqual({ ok: true, value: null })

    const picker = await adapter.pickerComponent(DRIVER_ID)
    expect(picker).toEqual({ ok: true, value: null })

    const importEntry = await adapter.importEntry(DRIVER_ID)
    expect(importEntry).toEqual({ ok: true, value: null })
  })

  it('refuses an entry specifier this build cannot resolve as invalid-entrypoint', async () => {
    const { adapter } = await createAdapter({
      entrypoints: { [ModelDriverEntryKind.MOUNT]: UNKNOWN_SPECIFIER },
    })

    const mount = await adapter.mountComponent({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })
    expect(mount.ok).toBe(false)
    if (!mount.ok)
      expect(mount.error.code).toBe(ContractFailureCode.INVALID_ENTRYPOINT)
  })

  it('imports an absolute runtime module URL when the build table ships no such entry', async () => {
    const mountUrl = `data:text/javascript,${encodeURIComponent('export default { name: \'RuntimeMount\' }')}`
    const { adapter } = await createAdapter({
      entrypoints: { [ModelDriverEntryKind.MOUNT]: mountUrl },
    })

    const mount = await adapter.mountComponent({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })

    expect(mount.ok).toBe(true)
    if (mount.ok)
      expect((mount.value as unknown as { name: string }).name).toBe('RuntimeMount')
  })

  it('loads the new mount module when a reloaded manager resolves a different entry URL', async () => {
    const entrypoints: Partial<Record<ModelDriverEntryKind, string>> = {
      [ModelDriverEntryKind.MOUNT]: `data:text/javascript,${encodeURIComponent('export default { name: \'FirstMount\' }')}`,
    }
    const { adapter } = await createAdapter({ entrypoints })

    const first = await adapter.mountComponent({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })
    expect(first.ok).toBe(true)
    if (first.ok)
      expect((first.value as unknown as { name: string }).name).toBe('FirstMount')

    entrypoints[ModelDriverEntryKind.MOUNT] = `data:text/javascript,${encodeURIComponent('export default { name: \'ReloadedMount\' }')}`
    const second = await adapter.mountComponent({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })

    expect(second.ok).toBe(true)
    if (second.ok)
      expect((second.value as unknown as { name: string }).name).toBe('ReloadedMount')
  })

  it('exposes the services a panel or picker is mounted with, once the entry has started', async () => {
    const { adapter, driver } = await createAdapter()
    expect(adapter.servicesFor(DRIVER_ID)).toBeUndefined()

    await adapter.ensureEntry(DRIVER_ID)

    const services = adapter.servicesFor(DRIVER_ID)
    expect(services).toBe(driver.started[0]?.services)
    // The panel prop and the driver's activation see one container, not two shapes of the same thing.
    expect(services?.modelDriverId).toBe(DRIVER_ID)
  })

  it('converts this window\'s pointer events into the box of the mount they happened in', async () => {
    const { adapter } = await createAdapter()
    await adapter.ensureEntry(DRIVER_ID)

    const services = adapter.servicesFor(DRIVER_ID)
    expect(services).toBeDefined()
    if (!services)
      return

    // Two mounts in one window is the case a single global coordinate space breaks.
    adapter.pointer.setBox('mount_a', { left: 100, top: 50 })
    adapter.pointer.setBox('mount_b', { left: 0, top: 0 })
    const first: RendererPointerEvent[] = []
    const second: RendererPointerEvent[] = []
    services.pointer.subscribe('mount_a', event => first.push(event))
    services.pointer.subscribe('mount_b', event => second.push(event))

    adapter.pointer.dispatch('mount_a', {
      phase: RendererPointerPhase.MOVE,
      pointerId: 7,
      clientX: 130,
      clientY: 80,
      pointerType: 'mouse',
    })

    expect(first).toHaveLength(1)
    expect(first[0]?.point).toEqual({ x: 30, y: 30 })
    expect(second).toHaveLength(0)

    await adapter.unregisterMount('mount_a')
    adapter.pointer.dispatch('mount_a', {
      phase: RendererPointerPhase.MOVE,
      pointerId: 7,
      clientX: 130,
      clientY: 80,
    })
    expect(first).toHaveLength(1)
  })

  it('asks the host to deliver an arbitrated publication, and reports how many windows heard it', async () => {
    const { host, adapter, driver } = await createAdapter()
    await adapter.ensureEntry(DRIVER_ID)

    const publication: ModelPromptPublication = {
      modelDriverId: DRIVER_ID,
      modelId: 'model_fixture',
      profileId: 'profile_fixture',
      text: 'Arbitrated.',
      tokens: [],
      version: 9,
      publishedAt: 2_000,
    }

    const result = await adapter.deliverPromptResolution(DRIVER_ID, publication)
    expect(result.ok).toBe(true)
    if (result.ok)
      expect(result.value.delivered).toBe(1)

    // The fake host loops the delivery straight back, as the real service does over IPC.
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(host.calls.promptResolutions).toHaveLength(1)
    expect(driver.resolutions.at(-1)?.publication.version).toBe(9)
  })

  it('raises and clears a prompt conflict through the prompt service, replaying the standing copy to a late handler', async () => {
    const { adapter, driver } = await createAdapter()
    await adapter.ensureEntry(DRIVER_ID)

    const publication: ModelPromptPublication = {
      modelDriverId: DRIVER_ID,
      modelId: 'model_fixture',
      profileId: 'profile_fixture',
      text: 'From the card.',
      tokens: ['wave'],
      version: 5,
      publishedAt: 2_000,
    }

    adapter.deliverPromptConflict(DRIVER_ID, publication)
    expect(driver.conflicts.at(-1)).toEqual(publication)
    adapter.deliverPromptConflict(DRIVER_ID, null)
    expect(driver.conflicts.at(-1)).toBeUndefined()

    // A prompt panel mounted while the conflict stands still sees it: the handler receives the current copy on
    // registration. Unsubscribing stops both later conflicts and the clear.
    adapter.deliverPromptConflict(DRIVER_ID, publication)
    const late: Array<ModelPromptPublication | undefined> = []
    const stop = adapter.servicesFor(DRIVER_ID)!.prompt.promptConflict!((copy) => {
      late.push(copy)
    })
    expect(late).toEqual([publication])
    stop()
    adapter.deliverPromptConflict(DRIVER_ID, null)
    expect(late).toEqual([publication])
  })

  it('stops listening once disposed', async () => {
    const { host, adapter } = await createAdapter()
    const receipt = await adapter.cues.send(envelope())
    if (!receipt.ok)
      throw new Error('the host refused the cue')

    adapter.dispose()
    host.settle(1)

    expect(await Promise.race([
      receipt.value.settled.then(() => 'settled'),
      Promise.resolve('still waiting'),
    ])).toBe('still waiting')
  })

  it('warns instead of throwing when the host cannot release a mount', async () => {
    const warnings: string[] = []
    const logger: HostLogger = {
      debug: () => {},
      info: () => {},
      warn: (_scope, ...args) => {
        warnings.push(args.map(String).join(' '))
      },
      error: () => {},
    }
    const { adapter } = await createAdapter({ failUnregister: true }, logger)
    const registered = await adapter.registerMount({ driverId: DRIVER_ID, surface: SURFACE, purpose: PURPOSE })
    if (!registered.ok)
      throw new Error('the host refused the mount')

    // Unmounting runs while a window is going away, so a refusal is a warning, not an exception.
    expect(await adapter.unregisterMount(registered.mountId)).toBeUndefined()

    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain(`Could not unregister mount \`${registered.mountId}\``)
  })

  it('resolves an entrypoint through the host and does not decide for it', async () => {
    const { adapter } = await createAdapter()

    const resolved = await adapter.resolveEntrypoint({
      driverId: DRIVER_ID,
      kind: ModelDriverEntryKind.MOUNT,
      surface: SURFACE,
      purpose: PURPOSE,
    })

    // The manager chooses; this only carries the answer.
    expect(resolved).toEqual({
      ok: true,
      value: { specifier: MOUNT_SPECIFIER },
    })
  })

  it('narrows a successful enable and passes a refusal through untouched', async () => {
    const allowed = await createAdapter()
    expect(await allowed.adapter.setEnabled(DRIVER_ID, true)).toEqual({ ok: true, value: undefined })

    const refused = await createAdapter({ failSetEnabled: true })
    const result = await refused.adapter.setEnabled(DRIVER_ID, false)

    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.error.message).toBe('the host is shutting down')
  })
})
