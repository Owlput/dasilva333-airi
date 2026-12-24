/**
 * The driver registry: declarations, managers, enable flags, row cache and renderer requests.
 * Declarations are validated before any manager module is loaded, and the registry holds no
 * runtime, probe result or storage: a manager reaches a window through `requestRenderer`.
 */
import type {
  ContractFailure,
  ContractResult,
  DriverInfo,
  EntrypointRequest,
  EntrypointResolution,
  HostLogger,
  ManagerChannel,
  ModelDriverId,
  ModelDriverManager,
  ModelDriverManagerFactory,
  ModelDriverManifest,
  ModelSummary,
  RegistryHandle,
  RendererMountPurpose,
  RendererMountSurfaceKind,
  RendererRequest,
  RequestRendererResult,
  Unsubscribe,
} from '../../contract'
import type { LiveMountRegistry } from './mounts'

import { errorMessageFrom } from '@moeru/std'

import {
  ContractFailureCode,
  DriverStatus,
  RendererRequestRefusal,
} from '../../contract'
import { validateManifest } from '../../validate'
/** One window's pipe to a driver's renderer half, tagged with the address it was opened for. */
interface ManagerChannelEntry {
  windowId: string
  driverId: ModelDriverId
  channel: ManagerChannel
  surface?: RendererMountSurfaceKind
  purpose?: RendererMountPurpose
}

/** A window that can run a driver's renderer code: the registry asks, it never opens one. */
export interface RendererHostPort {
  /** Renderer windows that are live right now, excluding the shared background window. */
  liveWindows: () => string[]
  /** Bring the shared background window up (lazily, once) and return its id, or `null` when it cannot start. */
  ensureBackgroundWindow: () => Promise<string | null>
  /** Run one driver's provider entry in one window and open a manager channel to it. */
  openProviderEntry: (
    windowId: string,
    request: RendererRequest,
  ) => Promise<{ ok: true, channel: ManagerChannel } | { ok: false, reason: RendererRequestRefusal }>
}

/** One driver the host knows how to load, named statically so main never imports an unchecked specifier. */
export interface DriverTableEntry {
  /** The id this entry expects the declaration to carry; a mismatch is refused as a wrong module. */
  driverId: ModelDriverId
  /** The manifest module's specifier, for diagnostics. */
  manifestSpecifier: string
  /** The specifier `manifest.entry.manager` must name. */
  managerSpecifier: string
  /** Loads and returns the manifest module's exported declaration. */
  loadManifest: () => Promise<unknown>
  /** Loads and returns the manager module's `createManager`. */
  loadManager: () => Promise<ModelDriverManagerFactory>
}

/** The persisted host state: enable flags, the row cache and legacy retention. */
export interface DriverStateSnapshot {
  version: 1
  /** Persisted enable flags; absent means "first run", which defaults to enabled. */
  enabled: Record<ModelDriverId, boolean>
  /** The last successful row pull per driver, for display while no renderer is up. */
  rows: Record<ModelDriverId, ModelSummary[]>
  /** When each of those pulls happened. */
  rowsUpdatedAt: Record<ModelDriverId, number>
  /** `legacy-retention/{driverId}`, owned by main's `state.json`; migration is the only writer. */
  legacyRetention: Record<ModelDriverId, boolean>
}

/** An empty snapshot, as a first run reads it. */
export function emptyDriverStateSnapshot(): DriverStateSnapshot {
  return {
    version: 1,
    enabled: {},
    rows: {},
    rowsUpdatedAt: {},
    legacyRetention: {},
  }
}

/** A declaration the host refused, with the reason it can show. */
export interface DriverRejection {
  driverId: ModelDriverId
  specifier: string
  error: ContractFailure
}

/** Something the registry changed or was told; `rows` is a cache write, `model-list-changed` a re-read request. */
export type DriverRegistryEvent
  = | { kind: 'declarations' }
    | { kind: 'flags', driverId: ModelDriverId }
    | { kind: 'rows', driverId: ModelDriverId }
    | { kind: 'model-list-changed', driverId: ModelDriverId }
    | { kind: 'manager', driverId: ModelDriverId, ok: boolean }
    | {
      kind: 'channel-closed'
      driverId: ModelDriverId
      windowId: string
      surface?: RendererMountSurfaceKind
      purpose?: RendererMountPurpose
    }

/** What the registry needs from its host. */
export interface DriverRegistryDependencies {
  mounts: LiveMountRegistry
  rendererHost: RendererHostPort
  logger: HostLogger
  now?: () => number
}

/** The host-side driver table: load, list, enable, and reach a renderer. */
export interface DriverRegistry {
  /** Read the table, validate every declaration and create the managers, once at startup. */
  load: (entries: DriverTableEntry[], state?: DriverStateSnapshot) => Promise<void>
  /**
   * Install one driver after `load` has fixed the boot table. A runtime plugin arrives through the
   * model-drivers hook this way; the same declaration validation, id-nesting law and manager
   * creation as `load` still apply. Before `load` it is a no-op because `tableEntries` already
   * carries the contribution the caller will load.
   */
  registerDriver: (entry: DriverTableEntry) => Promise<boolean>
  /** Every known driver, refusals included, sorted by id. */
  listDrivers: () => DriverInfo[]
  /** The manager of one driver, when one was created. */
  get: (driverId: ModelDriverId) => ModelDriverManager | undefined
  /** The accepted declaration of one driver. */
  manifestOf: (driverId: ModelDriverId) => ModelDriverManifest | undefined
  /** Whether the driver is enabled; an unknown driver is not. */
  isEnabled: (driverId: ModelDriverId) => boolean
  /** Whether this build accepted a declaration for the id. */
  isKnown: (driverId: ModelDriverId) => boolean
  /** Enable or disable a driver, creating or releasing its manager. */
  setEnabled: (driverId: ModelDriverId, enabled: boolean) => Promise<ContractResult<void>>
  /** Pull one driver's rows; the cache is written **only** from a successful pull. */
  refreshRows: (driverId: ModelDriverId) => Promise<ContractResult<ModelSummary[]>>
  /** The cached rows from the last successful pull. */
  getRows: (driverId: ModelDriverId) => ModelSummary[]
  /** Cache rows the app already has (a restored snapshot), never a source of truth. */
  primeRows: (rows: Record<ModelDriverId, ModelSummary[]>, at?: Record<ModelDriverId, number>) => void
  /** Open or reuse a renderer channel for one driver and address. */
  requestRenderer: (request: RendererRequest) => Promise<RequestRendererResult>
  /** A window went away: drop its channels and tell each manager which address it lost (`channel-closed`). */
  forgetManagerChannels: (windowId: string) => void
  /** Ask a driver's manager for one of its entry points. */
  resolveEntrypoint: (request: EntrypointRequest) => Promise<ContractResult<EntrypointResolution>>
  /** Re-create every manager as a main-process restart does; the row cache survives. */
  restartManagers: () => Promise<void>
  /**
   * Reload semantics for ONE driver (plugin handover §8.3/§10.6): release the manager and
   * re-create it from the table entry — which for a plugin-sourced driver reads the CURRENT
   * contribution — without touching the enable flag, the rows, or any other driver. The
   * reloaded driver's channels drop: their pipes belonged to the released manager.
   */
  reloadDriver: (driverId: ModelDriverId) => Promise<boolean>
  /** Release every manager and channel; nothing may answer afterwards. */
  release: () => Promise<void>
  /** Record whether the driver retained the legacy copies of its models (`legacy-retention/{driverId}`). */
  setLegacyRetention: (driverId: ModelDriverId, retained: boolean) => void
  /** The persisted part of host state, for `state.json`. */
  snapshot: () => DriverStateSnapshot
  /** Every declaration the host refused, with its reason. */
  rejections: () => DriverRejection[]
  /** Observe registry changes; returns an unsubscribe. */
  onEvent: (handler: (event: DriverRegistryEvent) => void) => Unsubscribe
}

/** Create the registry over its ports; `load` then reads the driver table. */
export function createDriverRegistry(deps: DriverRegistryDependencies): DriverRegistry {
  const now = deps.now ?? Date.now
  const logger = deps.logger

  const entries = new Map<ModelDriverId, DriverTableEntry>()
  const manifests = new Map<ModelDriverId, ModelDriverManifest>()
  const managers = new Map<ModelDriverId, ModelDriverManager>()
  const managerErrors = new Map<ModelDriverId, ContractFailure>()
  const enabled = new Map<ModelDriverId, boolean>()
  const rows = new Map<ModelDriverId, ModelSummary[]>()
  const rowsUpdatedAt = new Map<ModelDriverId, number>()
  const legacyRetention = new Map<ModelDriverId, boolean>()
  const rejections = new Map<ModelDriverId, DriverRejection>()
  /** Channels to renderers, keyed by window, driver and address; the address is part of the identity. */
  const channels = new Map<string, ManagerChannelEntry>()
  const handlers = new Set<(event: DriverRegistryEvent) => void>()
  const modelSubscriptions = new Map<ModelDriverId, Unsubscribe>()
  /** The `onChange` subscriptions each live manager made, dropped with it. */
  const handleDisposers = new Map<ModelDriverId, () => void>()

  let shuttingDown = false
  let loaded = false

  const channelKey = (
    windowId: string,
    driverId: ModelDriverId,
    surface?: RendererMountSurfaceKind,
    purpose?: RendererMountPurpose,
  ) => `${windowId}\u0000${driverId}\u0000${surface ?? '*'}\u0000${purpose ?? '*'}`

  // Assigned at the end: a handle calls back into the registry, which cannot exist before its factory.
  let registry: DriverRegistry

  const emit = (event: DriverRegistryEvent) => {
    for (const handler of [...handlers]) {
      try {
        handler(event)
      }
      catch {
        // One listener throwing must not stop the host from emitting the others.
      }
    }
  }

  const statusOf = (driverId: ModelDriverId): DriverStatus => {
    if (!manifests.has(driverId))
      return DriverStatus.NOT_INSTALLED
    if (managerErrors.has(driverId))
      return DriverStatus.ERROR
    return enabled.get(driverId)
      ? DriverStatus.ENABLED
      : DriverStatus.DISABLED
  }

  const isEnabled = (driverId: ModelDriverId): boolean => {
    if (!manifests.has(driverId))
      return false
    return enabled.get(driverId) ?? true
  }

  /** One handle per manager instance, and the subscriptions that instance made. */
  const createHandle = (driverId: ModelDriverId): { handle: RegistryHandle, dispose: () => void } => {
    const subscriptions = new Set<Unsubscribe>()

    const handle: RegistryHandle = {
      log: logger,
      requestRenderer: async request => registry.requestRenderer({ ...request, driverId }),
      listDrivers: () => registry.listDrivers(),
      isEnabled: id => isEnabled(id),
      // A manager hears driver-level changes and its own lost channels, nothing else.
      onChange: (handler) => {
        const unsubscribe = registry.onEvent((event) => {
          if (event.kind === 'channel-closed') {
            if (event.driverId !== driverId)
              return
            handler({
              kind: 'channel-closed',
              driverId: event.driverId,
              windowId: event.windowId,
              ...(event.surface === undefined
                ? {}
                : { surface: event.surface }),
              ...(event.purpose === undefined
                ? {}
                : { purpose: event.purpose }),
            })
            return
          }

          if (event.kind === 'rows' || event.kind === 'model-list-changed')
            return

          handler({ kind: 'drivers' })
        })

        const off = () => {
          subscriptions.delete(off)
          unsubscribe()
        }
        subscriptions.add(off)
        return off
      },
    }

    return {
      handle,
      dispose: () => {
        for (const off of [...subscriptions])
          off()
      },
    }
  }

  /** The message of a thrown value, for a failure whose only reader is a renderer seeing `error.message`. */
  const causeMessage = (error: unknown): string => errorMessageFrom(error) ?? (String(error))

  /** Load a driver's manager module and create its manager; a failure is recorded, not thrown. */
  const createManagerFor = async (driverId: ModelDriverId): Promise<boolean> => {
    const entry = entries.get(driverId)
    if (!entry)
      return false

    let dispose: (() => void) | undefined

    try {
      const factory = await entry.loadManager()
      const created = createHandle(driverId)
      dispose = created.dispose
      const manager = await factory(created.handle)
      if (!manager || typeof manager.deliver !== 'function') {
        dispose()
        throw new TypeError('createManager returned something that is not a ModelDriverManager')
      }
      managers.set(driverId, manager)
      handleDisposers.set(driverId, dispose)
      managerErrors.delete(driverId)

      // `model-list-changed` is a signal to pull, never a payload; a pull writes the cache and emits `rows`.
      const unsubscribe = manager.onModelsChanged(() => {
        emit({ kind: 'model-list-changed', driverId })
        void registry.refreshRows(driverId)
      })
      modelSubscriptions.set(driverId, unsubscribe)

      emit({ kind: 'manager', driverId, ok: true })
      return true
    }
    catch (error) {
      // A manager that subscribed before throwing must not stay attached to a registry that discarded it.
      dispose?.()
      handleDisposers.delete(driverId)
      const failure: ContractFailure = {
        code: ContractFailureCode.INTERNAL,
        message: `Driver \`${driverId}\` failed to create a manager: ${causeMessage(error)}`,
        cause: error,
      }
      managerErrors.set(driverId, failure)
      logger.error('model-drivers', failure.message, error)
      emit({ kind: 'manager', driverId, ok: false })
      return false
    }
  }

  const releaseManager = (driverId: ModelDriverId) => {
    modelSubscriptions.get(driverId)?.()
    modelSubscriptions.delete(driverId)
    handleDisposers.get(driverId)?.()
    handleDisposers.delete(driverId)
    managers.delete(driverId)
  }

  /** The failure for an entry point no manager can answer, naming which of the four causes it is. */
  const missingManagerFailure = (driverId: ModelDriverId): ContractFailure => {
    const rejection = rejections.get(driverId)
    if (rejection)
      return rejection.error

    if (!entries.has(driverId)) {
      return {
        code: ContractFailureCode.DRIVER_UNAVAILABLE,
        message: `No driver \`${driverId}\` is registered in this build; it has no manager and no entry points`,
      }
    }

    if (!(enabled.get(driverId) ?? true)) {
      return {
        code: ContractFailureCode.DRIVER_UNAVAILABLE,
        message: `Driver \`${driverId}\` is disabled; enable it before asking it for an entry point`,
      }
    }

    const failed = managerErrors.get(driverId)
    if (failed)
      return failed

    return {
      code: ContractFailureCode.DRIVER_UNAVAILABLE,
      message: `Driver \`${driverId}\` has no manager; the host has not created one for it`,
    }
  }

  /** Validate one table row and record its refusal when it cannot become a declaration. */
  const acceptDeclaration = async (entry: DriverTableEntry): Promise<ModelDriverManifest | undefined> => {
    entries.set(entry.driverId, entry)

    let declared: unknown
    try {
      declared = await entry.loadManifest()
    }
    catch (error) {
      rejections.set(entry.driverId, {
        driverId: entry.driverId,
        specifier: entry.manifestSpecifier,
        error: {
          code: ContractFailureCode.INTERNAL,
          // The cause goes into the message: a renderer asking for an entry point sees only `error.message`.
          message: `Could not load the declaration of \`${entry.driverId}\`: ${causeMessage(error)}`,
          cause: error,
        },
      })
      return undefined
    }

    // The table is static, so a module that is not the one the table named is refused.
    const validated = validateManifest(declared)
    if (!validated.ok) {
      rejections.set(entry.driverId, { driverId: entry.driverId, specifier: entry.manifestSpecifier, error: validated.error })
      logger.error('model-drivers', `Refused declaration for \`${entry.driverId}\`: ${validated.error.message}`)
      return undefined
    }

    const manifest = validated.value
    if (manifest.id !== entry.driverId) {
      rejections.set(entry.driverId, {
        driverId: entry.driverId,
        specifier: entry.manifestSpecifier,
        error: {
          code: ContractFailureCode.INVALID_PACKAGE,
          message: `The table names \`${entry.driverId}\` but the module declares \`${manifest.id}\``,
        },
      })
      return undefined
    }

    if (manifest.entry.manager !== entry.managerSpecifier) {
      rejections.set(entry.driverId, {
        driverId: entry.driverId,
        specifier: entry.manifestSpecifier,
        error: {
          code: ContractFailureCode.INVALID_ENTRYPOINT,
          message: `\`entry.manager\` names \`${manifest.entry.manager}\` but the table loads \`${entry.managerSpecifier}\``,
        },
      })
      return undefined
    }

    rejections.delete(entry.driverId)
    return manifest
  }

  registry = {
    async load(table, state) {
      if (loaded) {
        // A second `load` would replace managers that windows already hold channels to; restart explicitly.
        logger.warn('model-drivers', 'load() called twice; ignoring the second table')
        return
      }
      loaded = true

      const snapshot = state ?? emptyDriverStateSnapshot()

      // --- 1. declarations only ---------------------------------------------------------------
      for (const entry of table) {
        const manifest = await acceptDeclaration(entry)
        if (!manifest)
          continue

        manifests.set(entry.driverId, manifest)
        // First run defaults to enabled; a persisted flag wins, including a persisted `false`.
        enabled.set(entry.driverId, snapshot.enabled[entry.driverId] ?? true)
      }

      // --- 1b. dotted ids must not nest -------------------------------------------------------
      // `.` separates namespaces, so two nesting driver ids would share a storage prefix; both are refused.
      for (const outer of [
        ...manifests.keys(),
      ].sort()) {
        if (!manifests.has(outer))
          continue
        for (const inner of [
          ...manifests.keys(),
        ].sort()) {
          if (inner === outer || !inner.startsWith(`${outer}.`) || !manifests.has(inner))
            continue
          for (const driverId of [outer, inner]) {
            manifests.delete(driverId)
            enabled.delete(driverId)
            rejections.set(driverId, {
              driverId,
              specifier: entries.get(driverId)?.manifestSpecifier ?? '',
              error: {
                code: ContractFailureCode.INVALID_PACKAGE,
                message: `Driver ids are dotted namespaces, and \`${inner}\` nests inside \`${outer}\`; both are refused because their storage keys would overlap`,
              },
            })
            logger.error('model-drivers', `Refused \`${driverId}\`: its id nests with \`${driverId === outer
              ? inner
              : outer}\``)
          }
        }
      }

      for (const [driverId, cached] of Object.entries(snapshot.rows))
        rows.set(driverId, cached)
      for (const [driverId, at] of Object.entries(snapshot.rowsUpdatedAt))
        rowsUpdatedAt.set(driverId, at)
      for (const [driverId, retained] of Object.entries(snapshot.legacyRetention))
        legacyRetention.set(driverId, retained)

      emit({ kind: 'declarations' })

      // --- 2. managers, for the declarations that survived --------------------------------------
      // Only for enabled drivers: `setEnabled(false)` releases the manager.
      for (const driverId of manifests.keys()) {
        if (enabled.get(driverId) ?? true)
          await createManagerFor(driverId)
      }
    },

    async registerDriver(entry) {
      if (!loaded || manifests.has(entry.driverId))
        return false

      const manifest = await acceptDeclaration(entry)
      if (!manifest) {
        emit({ kind: 'declarations' })
        return false
      }

      // A new id may not nest inside an existing one after the table was loaded either: the
      // storage prefixes would overlap in the same way startup load refuses.
      const nested = [...manifests.keys()].find(driverId =>
        driverId.startsWith(`${manifest.id}.`) || manifest.id.startsWith(`${driverId}.`))
      if (nested) {
        const error: ContractFailure = {
          code: ContractFailureCode.INVALID_PACKAGE,
          message: `Driver ids are dotted namespaces, and \`${manifest.id}\` nests with \`${nested}\`; both would share a storage prefix`,
        }
        rejections.set(entry.driverId, { driverId: entry.driverId, specifier: entry.manifestSpecifier, error })
        logger.error('model-drivers', `Refused \`${manifest.id}\`: its id nests with \`${nested}\``)
        emit({ kind: 'declarations' })
        return false
      }

      manifests.set(entry.driverId, manifest)
      enabled.set(entry.driverId, true)
      emit({ kind: 'declarations' })
      return createManagerFor(entry.driverId)
    },

    listDrivers() {
      const ids = new Set<ModelDriverId>([
        ...manifests.keys(),
        ...rejections.keys(),
      ])
      return [...ids].sort().map<DriverInfo>((driverId) => {
        const manifest = manifests.get(driverId)
        return {
          driverId,
          name: manifest?.name ?? driverId,
          ...(manifest
            ? { version: manifest.driverVersion }
            : {}),
          status: statusOf(driverId),
          hasManager: managers.has(driverId),
        }
      })
    },

    get: driverId => managers.get(driverId),

    manifestOf: driverId => manifests.get(driverId),

    isEnabled,

    isKnown: driverId => manifests.has(driverId),

    async setEnabled(driverId, next) {
      if (!manifests.has(driverId)) {
        return {
          ok: false,
          error: {
            code: ContractFailureCode.DRIVER_UNAVAILABLE,
            message: `No driver \`${driverId}\` is registered`,
          },
        }
      }

      enabled.set(driverId, next)
      emit({ kind: 'flags', driverId })

      if (next) {
        // Enabling retries creation after a failure, or the toggle would be a no-op.
        if (!managers.has(driverId))
          await createManagerFor(driverId)
      }
      else {
        // Disabling releases the manager, so nothing of it can answer after the user turned it off.
        releaseManager(driverId)
      }

      return { ok: true, value: undefined }
    },

    async refreshRows(driverId) {
      const manager = managers.get(driverId)
      if (!manager) {
        return {
          ok: false,
          error: {
            code: ContractFailureCode.DRIVER_UNAVAILABLE,
            message: `Driver \`${driverId}\` has no manager`,
          },
        }
      }

      let result: ContractResult<ModelSummary[]>
      try {
        result = await manager.listModels()
      }
      catch (error) {
        return {
          ok: false,
          error: {
            code: ContractFailureCode.INTERNAL,
            message: `Driver \`${driverId}\` threw while listing models`,
            cause: error,
          },
        }
      }

      if (!result.ok) {
        // A failed pull leaves the previous cache: a stale list is a better answer than an empty one.
        logger.warn('model-drivers', `Listing models failed for \`${driverId}\`: ${result.error.message}`)
        return result
      }

      rows.set(driverId, result.value)
      rowsUpdatedAt.set(driverId, now())
      emit({ kind: 'rows', driverId })
      return result
    },

    getRows: driverId => rows.get(driverId) ?? [],

    primeRows(cached, at) {
      for (const [driverId, value] of Object.entries(cached))
        rows.set(driverId, value)
      for (const [driverId, value] of Object.entries(at ?? {}))
        rowsUpdatedAt.set(driverId, value)
    },

    async requestRenderer(request) {
      if (shuttingDown)
        return { ok: false, reason: RendererRequestRefusal.SHUTTING_DOWN }

      if (!isEnabled(request.driverId))
        return { ok: false, reason: RendererRequestRefusal.DRIVER_DISABLED }

      // 1. A channel this driver already has *for this address* is the cheapest reuse; the address must match.
      for (const cached of channels.values()) {
        if (cached.driverId !== request.driverId)
          continue
        if (cached.surface !== request.surface || cached.purpose !== request.purpose)
          continue
        return { ok: true, channel: cached.channel }
      }

      // 2. A live renderer that already serves the named surface, then any live renderer.
      let lastReason: RendererRequestRefusal | undefined
      for (const windowId of rankWindows(request)) {
        const opened = await deps.rendererHost.openProviderEntry(windowId, request)
        if (opened.ok) {
          channels.set(channelKey(windowId, request.driverId, request.surface, request.purpose), {
            windowId,
            driverId: request.driverId,
            channel: opened.channel,
            ...(request.surface === undefined
              ? {}
              : { surface: request.surface }),
            ...(request.purpose === undefined
              ? {}
              : { purpose: request.purpose }),
          })
          return { ok: true, channel: opened.channel }
        }
        lastReason = opened.reason
      }

      // 3. The shared background window, which is what makes a request work when no stage is open.
      const backgroundId = await deps.rendererHost.ensureBackgroundWindow()
      if (backgroundId === null)
        return { ok: false, reason: lastReason ?? RendererRequestRefusal.WINDOW_UNAVAILABLE }

      const opened = await deps.rendererHost.openProviderEntry(backgroundId, request)
      if (opened.ok) {
        channels.set(channelKey(backgroundId, request.driverId, request.surface, request.purpose), {
          windowId: backgroundId,
          driverId: request.driverId,
          channel: opened.channel,
          ...(request.surface === undefined
            ? {}
            : { surface: request.surface }),
          ...(request.purpose === undefined
            ? {}
            : { purpose: request.purpose }),
        })
        return { ok: true, channel: opened.channel }
      }
      return { ok: false, reason: opened.reason }
    },

    forgetManagerChannels(windowId) {
      // Collected, deleted, then reported: a manager reacting to the report must not be collected by this pass.
      const closed: ManagerChannelEntry[] = []
      for (const [key, cached] of channels) {
        if (cached.windowId !== windowId)
          continue
        channels.delete(key)
        closed.push(cached)
      }

      for (const cached of closed) {
        emit({
          kind: 'channel-closed',
          driverId: cached.driverId,
          windowId: cached.windowId,
          ...(cached.surface === undefined
            ? {}
            : { surface: cached.surface }),
          ...(cached.purpose === undefined
            ? {}
            : { purpose: cached.purpose }),
        })
      }
    },

    async resolveEntrypoint(request) {
      const manager = managers.get(request.driverId)
      if (!manager) {
        return {
          ok: false,
          error: missingManagerFailure(request.driverId),
        }
      }
      try {
        return await manager.resolveEntrypoint(request)
      }
      catch (error) {
        return {
          ok: false,
          error: {
            code: ContractFailureCode.INVALID_ENTRYPOINT,
            message: `Driver \`${request.driverId}\` threw while resolving an entry point`,
            cause: error,
          },
        }
      }
    },

    async reloadDriver(driverId) {
      if (!manifests.has(driverId))
        return false

      releaseManager(driverId)
      for (const [key, cached] of [...channels]) {
        if (cached.driverId === driverId)
          channels.delete(key)
      }
      if (!(enabled.get(driverId) ?? true))
        return true
      return createManagerFor(driverId)
    },

    async restartManagers() {
      // A restart keeps flags and rows, re-creates managers and drops every channel.
      for (const driverId of [
        ...managers.keys(),
      ])
        releaseManager(driverId)
      channels.clear()
      for (const driverId of manifests.keys()) {
        if (enabled.get(driverId) ?? true)
          await createManagerFor(driverId)
      }
    },

    async release() {
      shuttingDown = true
      for (const unsubscribe of modelSubscriptions.values()) {
        try {
          unsubscribe()
        }
        catch {
          // Releasing a subscription twice is not a reason to leave a manager attached.
        }
      }
      modelSubscriptions.clear()
      for (const dispose of handleDisposers.values()) {
        try {
          dispose()
        }
        catch {
          // Same rule for a manager's own subscriptions: teardown continues.
        }
      }
      handleDisposers.clear()
      // Managers have no lifecycle verb: dropping the reference is the whole teardown.
      managers.clear()
      channels.clear()
    },

    setLegacyRetention(driverId, retained) {
      legacyRetention.set(driverId, retained)
    },

    snapshot() {
      const state = emptyDriverStateSnapshot()
      for (const [driverId, value] of enabled)
        state.enabled[driverId] = value
      for (const [driverId, value] of rows)
        state.rows[driverId] = value
      for (const [driverId, value] of rowsUpdatedAt)
        state.rowsUpdatedAt[driverId] = value
      for (const [driverId, retained] of legacyRetention)
        state.legacyRetention[driverId] = retained
      return state
    },

    rejections: () => [
      ...rejections.values(),
    ],

    onEvent(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
  }

  /** Live windows ranked by how well they can serve the request: surface-serving first. */
  function rankWindows(request: RendererRequest): string[] {
    const live = deps.rendererHost.liveWindows()
    const serving = new Set(
      deps.mounts
        .snapshot()
        .filter((mount) => {
          if (request.surface !== undefined && mount.surface !== request.surface)
            return false
          if (request.purpose !== undefined && mount.purpose !== request.purpose)
            return false
          return true
        })
        .map(mount => mount.windowId),
    )

    return [...live].sort((left, right) => {
      const leftServing = serving.has(left)
        ? 0
        : 1
      const rightServing = serving.has(right)
        ? 0
        : 1
      return leftServing - rightServing
    })
  }

  return registry
}
