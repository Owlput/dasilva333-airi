import type { SdkLookup } from '@proj-airi/platform'

/**
 * The per-window adapter: the object each renderer window keeps to carry the host's protocol.
 * It owns no transport (everything crosses through `HostClient`) and composes per-driver storage from this
 * window's primitives; mounts and transactions belong to the registry and the broker.
 */
import type {
  CueAck,
  CueChannel,
  CueEnvelope,
  CueEnvelopeInput,
  CueSendOptions,
  CueSink,
  CueTransactionReceipt,
  CueWithdrawalReport,
  CueWithdrawalRequest,
  ModelPickerComponent,
  ModelPickerComponentModule,
  RendererMountComponent,
  RendererMountComponentModule,
} from '../contract'
import type { ModelDriverPanelDeclaration, ModelImportEntry, ModelImportEntryModule } from '../contract/components'
import type { HostLogger, HostServices, HostStorageInterface, ModelPromptPublication } from '../contract/host-services'
import type { ModelId, ModelProfileId } from '../contract/model'
import type { ModelSummary } from '../contract/references'
import type { EntrypointRequest, EntrypointResolution, MountRegistrationResult } from '../contract/registry'
import type {
  ContractResult,
  MaybePromise,
  ModelDriverId,
  MountId,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from '../contract/shared'
import type { HostClient, ModelDriverEntryRequest, ModelDriverHostState } from './client'
import type { PointerHub } from './core/pointer'
import type { DriverEntryStartOptions, DriverLoaderTable, DriverPanelsModule, DriverProviderEntry, DriverProviderModule } from './loaders'
import type { PromptSink, WindowStorage } from './storage'

import { errorMessageFrom } from '@moeru/std'

import { HostWindowKind } from '../contract/host-services'
import { ModelDriverEntryKind } from '../contract/registry'
import { ContractFailureCode } from '../contract/shared'
import { createIdMinter } from './core/ids'
import { createPointerHub } from './core/pointer'
import { importRuntimeDriverModule, isRuntimeDriverModuleSpecifier } from './loaders'
import { createConsoleLogger } from './logging'
import { createDriverWindowServices } from './services'
import { createDriverSharedValue, createDriverSharedValueHub } from './shared-value'
import { createDriverStorage, createDriverStorageHub } from './storage'

/** The primitives and policy one window's adapter is built from. */
export interface ModelDriverAdapterOptions {
  /** The adapter's client to the host's services; an implementation, not a transport. */
  client: HostClient
  /** This window's storage primitives; the adapter composes a per-driver namespace from them. */
  storage: WindowStorage
  /** Where a published prompt goes. The embedder builds the store from the same primitives. */
  prompts: PromptSink
  /** The specifiers this build can run; required, because that is host policy. */
  loaders: DriverLoaderTable
  /** Platform-owned SDK lookup handed to a driver through its services. */
  sdkLookup?: SdkLookup
  windowKind?: HostWindowKind
  logger?: HostLogger
}

/** A window's handle on the host protocol: identity, mounts, entries and services. */
export interface ModelDriverAdapter {
  /** This window's host-assigned identity. Resolved once, from the host, never constructed here. */
  windowId: () => Promise<string>
  /**
   * Mint a model id before an import; the driver receives it and must not rewrite it.
   */
  mintModelId: () => ModelId
  /** Mint the identity of a model profile, under the same rule as `mintModelId`. */
  mintProfileId: () => ModelProfileId
  /** This window's cue channel: `send` answers a nonce and settlement promise; observations are its own sends. */
  cues: CueChannel
  registerMount: (input: { driverId: ModelDriverId, surface: RendererMountSurfaceKind, purpose: RendererMountPurpose }) => Promise<MountRegistrationResult>
  unregisterMount: (mountId: MountId) => Promise<void>
  setReadiness: (mountId: MountId, readiness: RendererMountReadinessState) => Promise<ContractResult<void>>
  withdraw: (request: CueWithdrawalRequest) => Promise<ContractResult<CueWithdrawalReport>>
  resolveEntrypoint: (request: EntrypointRequest) => Promise<ContractResult<EntrypointResolution>>
  hostState: () => Promise<ModelDriverHostState>
  pullRows: (driverId: ModelDriverId) => Promise<ContractResult<ModelSummary[]>>
  setEnabled: (driverId: ModelDriverId, enabled: boolean) => Promise<ContractResult<void>>
  /** One driver's namespace, composed from this window's primitives. */
  storageFor: (driverId: ModelDriverId) => HostStorageInterface
  /** Start the entry the host named. */
  startEntry: (request: ModelDriverEntryRequest) => Promise<void>
  /** Start a driver's provider entry in this window, whether or not the host asked. */
  ensureEntry: (driverId: ModelDriverId) => Promise<ContractResult<void>>
  /** The provider entries running in this window, by driver. */
  entries: () => Map<ModelDriverId, DriverProviderEntry>
  /**
   * The `HostServices` container this window provides to one driver, built on first use.
   */
  servicesFor: (driverId: ModelDriverId) => HostServices | undefined
  /** Import the mount component the manager named; `null` when the driver ships none. */
  mountComponent: (input: {
    driverId: ModelDriverId
    surface: RendererMountSurfaceKind
    purpose: RendererMountPurpose
  }) => Promise<ContractResult<RendererMountComponent | null>>
  /** The driver's panel declarations, or an empty list when it ships none. */
  panelDeclarations: (driverId: ModelDriverId) => Promise<ContractResult<ModelDriverPanelDeclaration[]>>
  /** The driver's model picker component, or `null` when it ships none. */
  pickerComponent: (driverId: ModelDriverId) => Promise<ContractResult<ModelPickerComponent | null>>
  /** The driver's import surface, built with this window's container; `null` when it ships none. */
  importEntry: (driverId: ModelDriverId) => Promise<ContractResult<ModelImportEntry | null>>
  /** This window's pointer hub, keyed by registry mount id; a platform cursor arrives stamped `PLATFORM`. */
  pointer: PointerHub
  /** Hand a user-arbitrated prompt pair back to the driver that owns it. */
  deliverPromptResolution: (driverId: ModelDriverId, publication: ModelPromptPublication) => Promise<ContractResult<{ delivered: number }>>
  /** Raise (or clear, with `null`) the prompt conflict AIRI sees for a driver in this window. */
  deliverPromptConflict: (driverId: ModelDriverId, publication: ModelPromptPublication | null) => void
  /** Release every subscription, entry and channel this window started. */
  dispose: () => void
}

/** Build one window's adapter from its client, storage, prompt sink and loaders. */
export async function createModelDriverAdapter(options: ModelDriverAdapterOptions): Promise<ModelDriverAdapter> {
  const logger = options.logger ?? createConsoleLogger()
  const { client, loaders, prompts, storage } = options

  const unsubscribe: Array<() => void> = []
  /** This window's identity authority; one minter so two imports cannot collide. */
  const minter = createIdMinter()
  const entries = new Map<ModelDriverId, DriverProviderEntry>()
  const entrySpecifiers = new Map<ModelDriverId, string>()
  /** The container this window provides to one driver, by driver; built on demand. */
  const services = new Map<ModelDriverId, HostServices>()

  /** This window's pointer route, one per adapter; a mount id is unique in a window. */
  const pointer = createPointerHub({
    onError: (mountId, error) => logger.warn('model-drivers', `A pointer handler for \`${mountId}\` threw`, error),
  })

  /** The handlers drivers registered for a resolved prompt, by driver. */
  const promptResolutions = new Map<
    ModelDriverId,
    Set<(publication: ModelPromptPublication) => MaybePromise<ContractResult<void>>>
  >()

  /** The standing conflict per driver in this window, and the prompt-panel handlers waiting on it. */
  const promptConflicts = new Map<ModelDriverId, {
    current?: ModelPromptPublication
    handlers: Set<(publication: ModelPromptPublication | undefined) => MaybePromise<void>>
  }>()

  // One hub per window: two handles in the same window must see each other's writes.
  const storageHub = createDriverStorageHub()
  const storageFor = (driverId: ModelDriverId) => createDriverStorage({ store: storage, driverId, hub: storageHub })

  // The only cross-window path for a live value; storage is the record, this is the drag.
  const sharedValueHub = createDriverSharedValueHub({
    onError: error => logger.warn('model-drivers', 'A live value could not be broadcast to the other windows', error),
  })
  const sharedValueFor = (driverId: ModelDriverId) => createDriverSharedValue(sharedValueHub, driverId)

  // --- identity -----------------------------------------------------------------------------------

  let identity: Promise<string> | undefined
  const windowId = (): Promise<string> => {
    identity ??= client.identify().then(result => result.windowId)
    return identity
  }

  // --- settlements --------------------------------------------------------------------------------

  const waiting = new Map<number, (result: ContractResult<CueAck>) => void>()
  const earlySettlements = new Map<number, ContractResult<CueAck>>()

  unsubscribe.push(client.onCueSettled((payload) => {
    const resolve = waiting.get(payload.nonce)
    if (resolve) {
      waiting.delete(payload.nonce)
      resolve(payload.result)
      return
    }

    // Keep a settlement that beat the caller's resolver; an answer must not be lost.
    earlySettlements.set(payload.nonce, payload.result)
    if (earlySettlements.size > 64) {
      const oldest = earlySettlements.keys().next()
      if (!oldest.done)
        earlySettlements.delete(oldest.value)
    }
  }))

  // --- observations (this window's own sends only; there is no cross-window feed) -------------------

  const observers = new Set<CueSink>()

  const cues: CueChannel = {
    async send(input: CueEnvelopeInput, sendOptions?: CueSendOptions): Promise<ContractResult<CueTransactionReceipt>> {
      const submitted = await client.submitCue({
        envelope: input,
        ...(sendOptions
          ? { options: sendOptions }
          : {}),
      })
      if (!submitted.ok)
        return submitted

      const { nonce, settledImmediately } = submitted.value

      // The broker mints the correlation value, so the echoed envelope carries the host's, not the caller's.
      const envelope: CueEnvelope = {
        ...input,
        nonce,
        at: Date.now(),
      }
      for (const observer of [...observers]) {
        try {
          void observer.handle(envelope)
        }
        catch {
          // An observer must not be able to break a send it is only watching.
        }
      }

      if (settledImmediately) {
        return {
          ok: true,
          value: {
            nonce,
            settled: Promise.resolve(settledImmediately),
          },
        }
      }

      const early = earlySettlements.get(nonce)
      if (early) {
        earlySettlements.delete(nonce)
        return {
          ok: true,
          value: {
            nonce,
            settled: Promise.resolve(early),
          },
        }
      }

      const settled = new Promise<ContractResult<CueAck>>((resolve) => {
        waiting.set(nonce, resolve)
      })
      return {
        ok: true,
        value: { nonce, settled },
      }
    },

    subscribe(handler) {
      observers.add(handler)
      return () => {
        observers.delete(handler)
      }
    },
  }

  // --- entries ------------------------------------------------------------------------------------

  /** The container this window provides to one driver, built on first use; one per (window, driver). */
  const ensureServices = (driverId: ModelDriverId): HostServices => {
    const existing = services.get(driverId)
    if (existing)
      return existing

    const created = createDriverWindowServices({
      driverId,
      cues,
      storage: storageFor(driverId),
      sharedValue: sharedValueFor(driverId),
      prompt: {
        publish: (publication) => {
          void prompts.publish(publication).then((result) => {
            if (!result.ok)
              logger.error(driverId, `Rejected prompt publication: ${result.error.message}`)
          })
        },
        onResolution: (handler) => {
          const handlers = promptResolutions.get(driverId) ?? new Set()
          handlers.add(handler)
          promptResolutions.set(driverId, handlers)
          return () => {
            handlers.delete(handler)
          }
        },
        promptConflict: (handler) => {
          const conflict = promptConflicts.get(driverId) ?? {
            handlers: new Set(),
          }
          conflict.handlers.add(handler)
          promptConflicts.set(driverId, conflict)
          if (conflict.current !== undefined) {
            try {
              void Promise.resolve(handler(conflict.current)).catch((error) => {
                logger.warn(driverId, 'A prompt-conflict handler failed', error)
              })
            }
            catch (error) {
              logger.warn(driverId, 'A prompt-conflict handler failed', error)
            }
          }
          return () => {
            conflict.handlers.delete(handler)
          }
        },
      },
      logger,
      windowKind: options.windowKind ?? HostWindowKind.UNKNOWN,
      pointer: pointer.service,
      sdkLookup: options.sdkLookup,
    })
    services.set(driverId, created)
    return created
  }

  const invalidEntrypoint = (message: string): { ok: false, error: { code: ContractFailureCode, message: string } } => ({
    ok: false,
    error: { code: ContractFailureCode.INVALID_ENTRYPOINT, message },
  })

  /**
   * A build-shipped driver resolves through this window's static table. A runtime
   * plugin names its renderer entries by absolute module URL (http(s), the Electron
   * plugin scheme, or a blob), which is the only dynamic-import path the adapter allows.
   */
  const resolveEntryModuleLoader = (kind: ModelDriverEntryKind, specifier: string) =>
    loaders.resolve(kind, specifier)
    ?? (isRuntimeDriverModuleSpecifier(specifier)
      ? () => importRuntimeDriverModule(specifier)
      : undefined)

  /** Start a driver's provider entry in this window, or return the one already running. */
  const startProviderEntry = async (
    driverId: ModelDriverId,
    specifier: string,
  ): Promise<ContractResult<DriverProviderEntry>> => {
    const load = resolveEntryModuleLoader(ModelDriverEntryKind.PROVIDER, specifier)
    if (!load) {
      return invalidEntrypoint(`This build has no provider module for \`${specifier}\``)
    }

    try {
      const module = (await load()) as DriverProviderModule
      const startOptions: DriverEntryStartOptions = {
        driverId,
        services: ensureServices(driverId),
        send: (message) => {
          void client.sendManagerMessage({ driverId, message })
        },
      }

      const entry = await module.startProviderEntry(startOptions)
      entries.set(driverId, entry)
      entrySpecifiers.set(driverId, specifier)
      return { ok: true, value: entry }
    }
    catch (error) {
      logger.error(driverId, 'The provider entry failed to start', error)
      return {
        ok: false,
        error: {
          code: ContractFailureCode.INTERNAL,
          message: `The provider entry for \`${driverId}\` failed to start: ${errorMessageFrom(error) ?? (String(error))}`,
        },
      }
    }
  }

  const releaseProviderEntry = (driverId: ModelDriverId) => {
    const entry = entries.get(driverId)
    entries.delete(driverId)
    entrySpecifiers.delete(driverId)
    try {
      entry?.dispose?.()
    }
    catch (error) {
      logger.warn(driverId, 'A replaced provider entry failed to dispose', error)
    }
  }

  const startEntry = async (request: ModelDriverEntryRequest): Promise<void> => {
    // A repeated request for the same module reuses the running entry. A reloaded runtime
    // manager that names a different provider URL replaces it, disposing what it held.
    if (entries.has(request.driverId) && entrySpecifiers.get(request.driverId) === request.specifier) {
      await client.sendEntryResult({ requestId: request.requestId })
      return
    }
    if (entries.has(request.driverId))
      releaseProviderEntry(request.driverId)

    const started = await startProviderEntry(request.driverId, request.specifier)
    await client.sendEntryResult(started.ok
      ? { requestId: request.requestId }
      : {
          requestId: request.requestId,
          error: { code: started.error.code, message: started.error.message },
        })
  }

  /** Start a driver's provider entry here; the host steers channels by address, so a mount must host it. */
  const ensureEntry = async (driverId: ModelDriverId): Promise<ContractResult<void>> => {
    const resolved = await client.resolveEntrypoint({ driverId, kind: ModelDriverEntryKind.PROVIDER })
    if (!resolved.ok)
      return resolved
    if (!resolved.value) {
      return {
        ok: false,
        error: {
          code: ContractFailureCode.INVALID_ENTRYPOINT,
          message: `Driver \`${driverId}\` ships no provider entry`,
        },
      }
    }

    if (entries.has(driverId) && entrySpecifiers.get(driverId) === resolved.value.specifier)
      return { ok: true, value: undefined }
    if (entries.has(driverId))
      releaseProviderEntry(driverId)

    const started = await startProviderEntry(driverId, resolved.value.specifier)
    return started.ok
      ? { ok: true, value: undefined }
      : started
  }

  unsubscribe.push(client.onOpenEntry((request) => {
    void startEntry(request)
  }))

  // --- renderer entries: one path for every kind ---------------------------------------------------

  /**
   * Ask the manager which specifier an entry kind resolves to; `null` means it ships none.
   */
  const entrySpecifier = async (request: EntrypointRequest): Promise<ContractResult<string | null>> => {
    const resolved = await client.resolveEntrypoint(request)
    if (!resolved.ok)
      return resolved
    return {
      ok: true,
      value: resolved.value === null
        ? null
        : resolved.value.specifier,
    }
  }

  /**
   * Resolve one kind, import the module the manager named, and return what it exported.
   */
  const loadEntryModuleForSpecifier = async (request: EntrypointRequest, specifier: string): Promise<ContractResult<unknown>> => {
    const load = resolveEntryModuleLoader(request.kind, specifier)
    if (!load)
      return invalidEntrypoint(`This build ships no \`${request.kind}\` module for \`${specifier}\``)

    try {
      return { ok: true, value: await load() }
    }
    catch (error) {
      return invalidEntrypoint(`The \`${request.kind}\` module \`${specifier}\` failed to load: ${errorMessageFrom(error) ?? (String(error))}`)
    }
  }

  const loadEntryModule = async (request: EntrypointRequest): Promise<ContractResult<unknown>> => {
    const specifier = await entrySpecifier(request)
    if (!specifier.ok)
      return specifier
    if (specifier.value === null)
      return { ok: true, value: null }
    return await loadEntryModuleForSpecifier(request, specifier.value)
  }

  /**
   * One imported mount module per address/specifier, memoized; a refusal is forgotten, and a
   * manager that resolves a different specifier after reload gets a fresh module.
   */
  const mountModules = new Map<string, Promise<ContractResult<RendererMountComponentModule | null>>>()

  const loadMountModule = async (input: {
    driverId: ModelDriverId
    surface: RendererMountSurfaceKind
    purpose: RendererMountPurpose
  }): Promise<ContractResult<RendererMountComponentModule | null>> => {
    const request: EntrypointRequest = {
      driverId: input.driverId,
      kind: ModelDriverEntryKind.MOUNT,
      surface: input.surface,
      purpose: input.purpose,
    }
    const specifier = await entrySpecifier(request)
    if (!specifier.ok)
      return specifier
    if (specifier.value === null)
      return { ok: true, value: null }

    const resolvedSpecifier = specifier.value
    const prefix = `${input.driverId}\u0000${input.surface}\u0000${input.purpose}\u0000`
    const key = `${prefix}${resolvedSpecifier}`
    const existing = mountModules.get(key)
    if (existing)
      return existing

    // A reload changes the manager's answer, not this driver's identity: drop the prior
    // specifier's entry so the map follows the live manager rather than accumulating rows.
    for (const cachedKey of mountModules.keys()) {
      if (cachedKey.startsWith(prefix) && cachedKey !== key)
        mountModules.delete(cachedKey)
    }

    const loading = (async () => {
      const loaded = await loadEntryModuleForSpecifier(request, resolvedSpecifier)
      if (!loaded.ok)
        return loaded
      if (loaded.value === null)
        return { ok: true as const, value: null }
      return { ok: true as const, value: loaded.value as RendererMountComponentModule }
    })()

    mountModules.set(key, loading)
    void loading.then((result) => {
      if (!result.ok)
        mountModules.delete(key)
    })
    return loading
  }

  const mountComponent = async (input: {
    driverId: ModelDriverId
    surface: RendererMountSurfaceKind
    purpose: RendererMountPurpose
  }): Promise<ContractResult<RendererMountComponent | null>> => {
    const loaded = await loadMountModule(input)
    if (!loaded.ok)
      return loaded
    if (loaded.value === null)
      return { ok: true, value: null }
    return { ok: true, value: loaded.value.default }
  }

  const panelDeclarations = async (driverId: ModelDriverId): Promise<ContractResult<ModelDriverPanelDeclaration[]>> => {
    const loaded = await loadEntryModule({ driverId, kind: ModelDriverEntryKind.PANELS })
    if (!loaded.ok)
      return loaded
    if (loaded.value === null)
      return { ok: true, value: [] }

    const module = loaded.value as DriverPanelsModule
    // A constant list or a lazy function; a module with neither is a declaration bug, not an empty driver.
    try {
      const declarations = 'declarations' in module
        ? await module.declarations()
        : module.default
      if (!Array.isArray(declarations))
        return invalidEntrypoint('The panels module did not resolve a declaration list')
      return { ok: true, value: declarations }
    }
    catch (error) {
      return invalidEntrypoint(`The panels module failed to resolve its declarations: ${errorMessageFrom(error) ?? (String(error))}`)
    }
  }

  const pickerComponent = async (driverId: ModelDriverId): Promise<ContractResult<ModelPickerComponent | null>> => {
    const loaded = await loadEntryModule({ driverId, kind: ModelDriverEntryKind.PICKER })
    if (!loaded.ok)
      return loaded
    if (loaded.value === null)
      return { ok: true, value: null }
    return { ok: true, value: (loaded.value as ModelPickerComponentModule).default }
  }

  const importEntry = async (driverId: ModelDriverId): Promise<ContractResult<ModelImportEntry | null>> => {
    const loaded = await loadEntryModule({ driverId, kind: ModelDriverEntryKind.IMPORT })
    if (!loaded.ok)
      return loaded
    if (loaded.value === null)
      return { ok: true, value: null }

    try {
      // A factory over this window's container, so the probe and the commit share the driver's namespace.
      return {
        ok: true,
        value: await (loaded.value as ModelImportEntryModule).createImportEntry({
          services: ensureServices(driverId),
        }),
      }
    }
    catch (error) {
      return invalidEntrypoint(`The import module failed to build an entry: ${errorMessageFrom(error) ?? (String(error))}`)
    }
  }

  unsubscribe.push(client.onManagerMessage((payload) => {
    entries.get(payload.driverId)?.onMessage(payload.message)
  }))

  unsubscribe.push(client.onPromptResolution((payload) => {
    const handlers = promptResolutions.get(payload.driverId)
    if (!handlers)
      return

    // One handler failing must not stop the others; the host already committed the decision.
    for (const handler of [...handlers]) {
      void (async () => {
        try {
          const result = await handler(payload.publication)
          if (!result.ok)
            logger.warn('model-drivers', `Driver \`${payload.driverId}\` did not record the resolved prompt: ${result.error.message}`)
        }
        catch (error) {
          logger.error(payload.driverId, 'A driver threw while recording a resolved prompt', error)
        }
      })()
    }
  }))

  // --- mounts -------------------------------------------------------------------------------------

  const adapter: ModelDriverAdapter = {
    windowId,
    mintModelId: () => minter.mintModelId(),
    mintProfileId: () => minter.mintProfileId(),
    cues,

    registerMount: async ({ driverId, surface, purpose }) => {
      // The identity is resolved first, so the host has a window to register the mount in before it issues an id.
      await windowId()
      return client.registerMount({ driverId, surface, purpose })
    },

    async unregisterMount(mountId) {
      // Release the pointer first: the element is already going away and the host's answer cannot change that.
      pointer.release(mountId)
      const result = await client.unregisterMount({ mountId })
      if (!result.ok)
        logger.warn('model-drivers', `Could not unregister mount \`${mountId}\`: ${result.error.message}`)
    },

    async setReadiness(mountId, readiness) {
      // A refused transition is returned to the caller; a mount that is not ready never receives a cue.
      const result = await client.reportReadiness({ mountId, readiness })
      if (!result.ok)
        logger.warn('model-drivers', `Refused readiness \`${readiness}\` for \`${mountId}\`: ${result.error.message}`)
      return result
    },

    withdraw: request => client.withdrawCues(request),

    resolveEntrypoint: request => client.resolveEntrypoint(request),

    hostState: () => client.hostState(),

    pullRows: driverId => client.pullRows({ driverId }),

    async setEnabled(driverId, enabled) {
      const result = await client.setEnabled({ driverId, enabled })
      return result.ok
        ? { ok: true, value: undefined }
        : result
    },

    storageFor,

    startEntry,
    ensureEntry,

    entries: () => entries,

    servicesFor: driverId => services.get(driverId),

    mountComponent,
    panelDeclarations,
    pickerComponent,
    importEntry,

    deliverPromptResolution: (driverId, publication) => client.deliverPromptResolution({ driverId, publication }),

    deliverPromptConflict(driverId, publication) {
      const conflict = promptConflicts.get(driverId) ?? {
        handlers: new Set(),
      }
      promptConflicts.set(driverId, conflict)
      if (publication)
        conflict.current = publication
      else
        delete conflict.current
      for (const handler of [...conflict.handlers]) {
        try {
          void Promise.resolve(handler(publication ?? undefined)).catch((error) => {
            logger.warn(driverId, 'A prompt-conflict handler failed', error)
          })
        }
        catch (error) {
          logger.warn(driverId, 'A prompt-conflict handler failed', error)
        }
      }
    },

    pointer,

    dispose() {
      for (const stop of unsubscribe.splice(0))
        stop()
      for (const entry of entries.values())
        entry.dispose?.()
      entries.clear()
      entrySpecifiers.clear()
      services.clear()
      promptResolutions.clear()
      promptConflicts.clear()
      waiting.clear()
      earlySettlements.clear()
      observers.clear()
      pointer.dispose()
      sharedValueHub.dispose()
    },
  }

  return adapter
}
