/**
 * The stub driver: a DOM-free test fixture of the driver half, split into a manager half and a window half.
 * The two talk only through the manager channel, the protocol is the driver's own, and it can fail on demand.
 */
import type {
  CapabilityVocabulary,
  ContractFailure,
  ContractResult,
  CueAck,
  CueEnvelope,
  CueOutcome,
  CueWithdrawalOutcome,
  CueWithdrawalReport,
  CueWithdrawalRequest,
  EntrypointResolution,
  HostServices,
  LegacyRestorePayload,
  ManagerChannel,
  ModelCapabilityDescriptor,
  ModelConfirmOptions,
  ModelDescriptor,
  ModelDriverActivationReport,
  ModelDriverCapabilities,
  ModelDriverEntryKind,
  ModelDriverId,
  ModelDriverImportReport,
  ModelDriverLegacyHandoverEntry,
  ModelDriverLegacyHandoverReport,
  ModelDriverManager,
  ModelDriverManifest,
  ModelDriverRuntime,
  ModelDriverTransferBundle,
  ModelId,
  ModelImportCommit,
  ModelProfileDescriptor,
  ModelProfileId,
  ModelPromptPublication,
  ModelProvider,
  ModelSummary,
  ModelTransferBundle,
  MountCommandAnswer,
  MountQueryAnswer,
  MountSelection,
  RegistryHandle,
  RendererMountHitArea,
  RendererMountPoint,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from '../../contract'

import {
  ActTokenKind,
  CapabilityDiscoveryMode,
  ContractFailureCode,
  CueKind,
  CueRejection,
  ModelCapabilityKind,
  RendererMountReadinessState as Readiness,
  RendererMountInteractionMode,
  CueWithdrawalOutcome as WithdrawalOutcome,
} from '../../contract'

/** The stub driver's id, and the specifiers its declaration and manager are loaded from. */
export const STUB_DRIVER_ID = 'ai.moeru.airi.test.stub'
export const STUB_MANIFEST_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubManifest'
export const STUB_MANAGER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubManager'
/** The provider entry a manager names to start the window half; `stub-modules.ts` resolves it. */
export const STUB_PROVIDER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubProvider'
/** The mount, panels and picker entries `stub-modules.ts` provides. */
export const STUB_MOUNT_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubMount'
export const STUB_PANEL_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubPanels'
export const STUB_PICKER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubPicker'

/** The capabilities the stub declares; complete, since `validateManifest` checks every key. */
export const STUB_CAPABILITIES: ModelDriverCapabilities = {
  probe: true,
  previewModel: true,
  capabilityDiscovery: CapabilityDiscoveryMode.STATIC,
  profiles: true,
  prompt: true,
  modelTransfer: true,
  driverTransfer: true,
  panels: true,
  deactivate: true,
  purge: true,
  migration: true,
  cues: [
    CueKind.ACT,
    CueKind.EXPRESSION,
    CueKind.MOTION,
    CueKind.EFFECT,
    CueKind.PROFILE,
    CueKind.GAZE,
    CueKind.CAPTURE,
    CueKind.RESET,
    CueKind.CAPTION,
  ],
  interactionModes: [RendererMountInteractionMode.NONE, RendererMountInteractionMode.TACTILE],
  occupiesPoint: true,
  hitTest: true,
  stopAll: true,
  dispose: true,
}

/** The declaration the stub registers. */
export const STUB_MANIFEST: ModelDriverManifest = {
  id: STUB_DRIVER_ID,
  name: 'Stub Stage Driver',
  driverVersion: '0.1.0',
  contractVersion: { major: 0, minor: 1, patch: 0 },
  capabilities: STUB_CAPABILITIES,
  requirements: { wasm: false },
  entry: { manager: STUB_MANAGER_SPECIFIER },
}

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

// ---- The driver's own state (its "storage", as far as the host is concerned) ----

/** One model the stub holds. */
export interface StubModel {
  modelId: ModelId
  profileId: ModelProfileId
  name: string
  authorName?: string
}

/** The stub's own storage: what the host treats as driver state. */
export interface StubDriverState {
  models: Map<ModelId, StubModel>
  /** What `migrate` retained, by model id. */
  retained: Map<ModelId, ModelDriverLegacyHandoverEntry>
  modelBundles: Map<ModelId, Blob>
  driverBundle?: Blob
  publications: Map<string, ModelPromptPublication>
  /** Publications the host handed back through `HostServices.prompt.onResolution`; numbering continues from them. */
  resolutions: ModelPromptPublication[]
  /** The services each window was activated with, by window id. */
  services: Map<string, HostServices>
  activations: number
  deactivations: number
  purges: number
  /** Scripted failures, so a test can make the driver refuse. */
  failures: {
    listModels?: ContractFailure
    deliver?: ContractFailure
    confirmImport?: ContractFailure
    restore?: ContractFailure
    migrate?: ContractFailure
    /** Drop a handover instead of retaining it (`retained: false`). */
    retain?: false
    /** Answer an ack that names another driver or another correlation. */
    misattributeAck?: 'driver' | 'nonce'
  }
  /** Every envelope the window-side half was given, in order. */
  delivered: CueEnvelope[]
  /** When set, a delivery blocks on this promise before answering, holding a transaction in `running`. */
  deliverGate?: Promise<void>
}

/** An empty driver state. */
export function createStubDriverState(): StubDriverState {
  return {
    models: new Map(),
    retained: new Map(),
    modelBundles: new Map(),
    publications: new Map(),
    resolutions: [],
    services: new Map(),
    activations: 0,
    deactivations: 0,
    purges: 0,
    failures: {},
    delivered: [],
  }
}

// ---- A mount: readiness, cue handling, hit testing, capture ----

/** What a mount is created with. */
export interface StubMountOptions {
  surface: RendererMountSurfaceKind
  purpose: RendererMountPurpose
  /**
   * The driver this mount answers as. Defaults to the harness stub id; a second
   * fixture driver (the `model-drivers` hand-off suites) must not echo the first's
   * identity, or the broker rejects its own transaction.
   */
  driverId?: ModelDriverId
  /** A `load` this mount must fail, reported as an error with readiness going to `model-error`. */
  failLoad?: ContractFailure
  /** Answer a `capture` with bytes that are not bytes, to exercise the host's payload check. */
  brokenCapture?: 'string'
}

/** The stub's mount: a plain object, so the whole protocol runs in Node with no DOM. */
export interface StubMount {
  readonly surface: RendererMountSurfaceKind
  readonly purpose: RendererMountPurpose
  readonly modelIds: ModelId[]
  received: CueEnvelope[]
  readiness: () => RendererMountReadinessState
  /** Move readiness; the host validates the transition. */
  moveTo: (state: RendererMountReadinessState) => void
  /** Attach the registry-issued mount id, so an ack can carry it. */
  attach: (mountId: string) => void
  handle: (envelope: CueEnvelope) => Promise<ContractResult<CueAck>>
  occupiesPoint: (point: RendererMountPoint) => boolean
  hitTest: (point: RendererMountPoint) => RendererMountHitArea | null
}

/** Create a mount for one surface and purpose. */
export function createStubMount(options: StubMountOptions, state: StubDriverState): StubMount {
  let readiness: RendererMountReadinessState = Readiness.UNMOUNTED
  let mountId: string | undefined
  const modelIds: ModelId[] = []
  const driverId = options.driverId ?? STUB_DRIVER_ID

  const mount: StubMount = {
    surface: options.surface,
    purpose: options.purpose,
    modelIds,
    received: [],

    readiness: () => readiness,

    moveTo: (next) => {
      readiness = next
    },

    attach: (id) => {
      mountId = id
    },

    async handle(envelope) {
      mount.received.push(envelope)
      state.delivered.push(envelope)

      const results: CueOutcome[] = []

      for (const cue of envelope.cues) {
        if (cue.kind === CueKind.LOAD) {
          if (options.failLoad) {
            readiness = Readiness.MODEL_ERROR
            // A broken load fails the whole send: the caller needs the reason.
            return { ok: false, error: options.failLoad }
          }

          const model = state.models.get(cue.modelId)
          if (!model) {
            readiness = Readiness.MODEL_ERROR
            return fail(ContractFailureCode.ASSET_MISSING, `No model \`${cue.modelId}\``)
          }

          readiness = Readiness.LOADING_MODEL
          if (!modelIds.includes(cue.modelId))
            modelIds.push(cue.modelId)
          readiness = Readiness.MODEL_LOADED
          results.push({
            status: 'resolved',
            value: { kind: CueKind.LOAD },
          })
          continue
        }

        if (!STUB_CAPABILITIES.cues.includes(cue.kind)) {
          results.push({
            status: 'rejected',
            reason: CueRejection.UNSUPPORTED_CUE,
            message: `\`${cue.kind}\` is not declared`,
          })
          continue
        }

        if (cue.kind === CueKind.CAPTURE) {
          // Shaped past the type system: this stands in for a driver's own malformed result.
          const data: unknown = options.brokenCapture === 'string'
            ? 'iVBORw0KGgo='
            : new ArrayBuffer(16)
          results.push({
            status: 'resolved',
            value: {
              kind: CueKind.CAPTURE,
              mime: 'image/png',
              data,
              width: 2,
              height: 2,
            },
          } as CueOutcome)
          continue
        }

        results.push({
          status: 'resolved',
          value: { kind: cue.kind },
        })
      }

      return ok({
        nonce: envelope.nonce,
        modelDriverId: driverId,
        ...(mountId
          ? { mountId }
          : {}),
        results,
        handled: results.every(result => result.status === 'resolved'),
      })
    },

    occupiesPoint: point => point.x >= 0 && point.y >= 0,
    hitTest: point => (point.x >= 0 && point.y >= 0
      ? { areaId: 'head', name: 'Head' }
      : null),
  }

  return mount
}

// ---- The channel protocol: the driver's own, which the host never reads ----

type StubCall
  = | { type: 'call', id: number, method: 'list-models' }
    | { type: 'call', id: number, method: 'deliver', envelope: CueEnvelope }
    | { type: 'call', id: number, method: 'withdraw', request: CueWithdrawalRequest }
    | { type: 'call', id: number, method: 'query-mount', selection: MountSelection, query: { kind: 'readiness' } }
    | { type: 'call', id: number, method: 'command-mount', selection: MountSelection }

type StubReply
  = | { type: 'result', id: number, value: unknown }
    | { type: 'error', id: number, error: ContractFailure }
    | { type: 'notify', method: 'models-changed' }

function isStubCall(message: unknown): message is StubCall {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'call'
}

function isStubReply(message: unknown): message is StubReply {
  return typeof message === 'object' && message !== null && typeof (message as { type?: unknown }).type === 'string'
}

// ---- The window half: runtime and provider ----

/** What one window's runtime half is created with. */
export interface StubRuntimeOptions {
  state: StubDriverState
  /** The driver identity every answer from this half carries. Defaults to the harness stub id. */
  driverId?: ModelDriverId
  /** This window's mounts. The window-side half filters them by the envelope's target. */
  mounts: StubMount[]
  /** `true` (default) publishes a prompt for every known model when activated, as a prompt-capable driver must. */
  publishOnActivate?: boolean
  /** Publish an empty pair instead of a text, to prove `('', [])` is a value. */
  publishEmpty?: boolean
  windowId?: string
  /** Tell the manager this window's model list changed, so the registry pulls. */
  notifyModelsChanged?: () => void
}

/** A window half: the runtime, and the channel handler that feeds it. */
export interface StubRendererHalf {
  runtime: ModelDriverRuntime
  /** Feed one manager-channel message in. Replies go back through `reply`. */
  handleMessage: (message: unknown, reply: (message: StubReply) => void) => void
}

/** Mint the next publication for one model and profile. */
function promptFor(state: StubDriverState, driverId: ModelDriverId, model: StubModel, empty: boolean): ModelPromptPublication {
  const key = `${model.modelId}/${model.profileId}`
  const version = (state.publications.get(key)?.version ?? 0) + 1
  return {
    modelDriverId: driverId,
    modelId: model.modelId,
    profileId: model.profileId,
    text: empty
      ? ''
      : `You are rendering ${model.name}.`,
    tokens: empty
      ? []
      : ['happy'],
    version,
    publishedAt: Date.now(),
  }
}

/** Build the window half for one window's state and mounts. */
export function createStubRendererHalf(options: StubRuntimeOptions): StubRendererHalf {
  const { state, mounts } = options
  const driverId = options.driverId ?? STUB_DRIVER_ID
  const publishOnActivate = options.publishOnActivate ?? true
  const publishEmpty = options.publishEmpty ?? false
  const modelListeners = new Set<() => void>()

  const notifyModelsChanged = () => {
    for (const listener of [...modelListeners])
      listener()
    options.notifyModelsChanged?.()
  }

  const descriptorFor = (model: Pick<StubModel, 'modelId' | 'name' | 'authorName'>): ModelDescriptor => ({
    modelDriverId: driverId,
    modelId: model.modelId,
    name: model.name,
    importedAt: Date.now(),
    ...(model.authorName
      ? {
          author: { name: model.authorName },
        }
      : {}),
  })

  const commit = (confirm: ModelConfirmOptions): ContractResult<ModelImportCommit> => {
    if (state.failures.confirmImport)
      return { ok: false, error: state.failures.confirmImport }

    // Per-entry settlement: one bad part does not fail the commit or roll back the others.
    const entries = confirm.selections.map((selection) => {
      const stored: StubModel = {
        modelId: selection.modelId,
        profileId: selection.profileId,
        name: selection.name ?? 'Stub model',
      }
      state.models.set(stored.modelId, stored)
      return {
        selection,
        result: ok(descriptorFor(stored)),
      }
    })

    notifyModelsChanged()
    return ok({ entries })
  }

  const provider: ModelProvider = {
    modelDriverId: driverId,

    list: () => ok([
      ...state.models.values(),
    ].map(descriptorFor)),

    async remove(modelId) {
      // Idempotent: removing what is already gone is still success.
      state.models.delete(modelId)
      state.retained.delete(modelId)
      notifyModelsChanged()
      return ok(undefined)
    },

    probe(input) {
      if (input.files.length === 0 && !input.url)
        return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'The stub needs at least one file or a url')
      // Two-phase import: `probe` writes nothing and hands back the commit callback.
      return ok({
        confidence: 1,
        name: input.fileNames?.[0] ?? 'Stub package',
        parts: [
          {
            partIndex: 0,
            name: 'Stub model',
            meta: { format: 'stub' },
          },
        ],
        confirmImport: commit,
      })
    },

    preview: () => ok(null),

    modelCapabilities() {
      const items: ModelCapabilityDescriptor[] = [
        { key: 'happy', kind: ModelCapabilityKind.EXPRESSION, label: 'Happy' },
        { key: 'wave', kind: ModelCapabilityKind.MOTION, label: 'Wave' },
        { key: 'sparkle', kind: ModelCapabilityKind.EFFECT, label: 'Sparkle' },
        { key: 'face', kind: ModelCapabilityKind.POINT_OF_INTEREST, label: 'Face' },
      ]
      return ok(items)
    },

    vocabulary() {
      const vocabulary: CapabilityVocabulary = {
        items: [
          { key: 'happy', tokenKind: ActTokenKind.EMOTION, label: 'Happy' },
          { key: 'wave', tokenKind: ActTokenKind.MOTION, label: 'Wave' },
        ],
        instructions: 'Use ACT tokens to act.',
      }
      return ok(vocabulary)
    },

    listProfiles(modelId) {
      const model = state.models.get(modelId)
      if (!model)
        return ok([])
      const profiles: ModelProfileDescriptor[] = [
        { profileId: model.profileId, name: 'Default' },
      ]
      return ok(profiles)
    },

    saveProfile: (_modelId, profileId) => ok({ profileId, name: 'Saved' }),

    removeProfile: () => ok(undefined),

    export(modelId) {
      const model = state.models.get(modelId)
      if (!model)
        return fail(ContractFailureCode.ASSET_MISSING, `No model \`${modelId}\``)
      const transfer: ModelTransferBundle = {
        descriptor: descriptorFor(model),
        payload: state.modelBundles.get(modelId) ?? new Blob([modelId]),
      }
      return ok(transfer)
    },

    import(bundle) {
      state.modelBundles.set(bundle.descriptor.modelId ?? 'unknown', bundle.payload)
      return ok(bundle.descriptor)
    },
  }

  const runtime: ModelDriverRuntime = {
    manifest: STUB_MANIFEST,
    provider,

    async activate(injected): Promise<ContractResult<ModelDriverActivationReport>> {
      state.activations += 1
      if (options.windowId)
        state.services.set(options.windowId, injected)

      // An arbitrated or seeded publication becomes the version the next one continues from.
      injected.prompt.onResolution(async (publication) => {
        state.resolutions.push(publication)
        state.publications.set(`${publication.modelId}/${publication.profileId}`, publication)
        return ok(undefined)
      })

      // A prompt-capable driver must publish once per model and profile on activation.
      if (publishOnActivate) {
        for (const model of state.models.values()) {
          const publication = promptFor(state, driverId, model, publishEmpty)
          state.publications.set(`${model.modelId}/${model.profileId}`, publication)
          injected.prompt.publish(publication)
        }
      }

      return ok({ warnings: [] })
    },

    async deactivate() {
      state.deactivations += 1
    },

    // Complete, and the same record the declaration carries: no resource limits to discover.
    rendererCapabilities: () => ok(STUB_CAPABILITIES),

    export() {
      const bundle: ModelDriverTransferBundle = {
        modelDriverId: driverId,
        payload: state.driverBundle ?? new Blob([
          JSON.stringify([
            ...state.models.keys(),
          ]),
        ]),
      }
      return ok(bundle)
    },

    async import(bundle) {
      state.driverBundle = bundle.payload
      const report: ModelDriverImportReport = { warnings: [] }
      return ok(report)
    },

    purge() {
      state.purges += 1
      state.models.clear()
      state.retained.clear()
      state.modelBundles.clear()
      state.driverBundle = undefined
      return ok(undefined)
    },

    migrate(entry: ModelDriverLegacyHandoverEntry): ContractResult<ModelDriverLegacyHandoverReport> {
      if (state.failures.migrate)
        return { ok: false, error: state.failures.migrate }

      // A driver that cannot keep the payload says so instead of failing: no marker is written.
      if (state.failures.retain === false) {
        return ok({
          retained: false,
          warnings: ['The fixture was told not to retain this handover'],
        })
      }

      // Retain, never copy: the entry holds the same `Uint8Array` instances the handover carried.
      state.retained.set(entry.modelId, entry)
      return ok({ retained: true, unused: [], warnings: [] })
    },

    restoreLegacy(modelId): ContractResult<LegacyRestorePayload> {
      if (state.failures.restore)
        return { ok: false, error: state.failures.restore }

      const retained = state.retained.get(modelId)
      if (!retained)
        return fail(ContractFailureCode.ASSET_MISSING, `No retained legacy entry for \`${modelId}\``)

      return ok({
        schemaVersion: retained.schemaVersion,
        driverId,
        modelId: retained.modelId,
        legacyModelId: retained.legacyModelId,
        meta: retained.meta,
        ...(retained.values
          ? { values: retained.values }
          : {}),
        ...(retained.placement
          ? { placement: retained.placement }
          : {}),
        ...(retained.outfits
          ? { outfits: retained.outfits }
          : {}),
        ...(retained.prompt
          ? { prompt: retained.prompt }
          : {}),
        ...(retained.files
          ? { files: retained.files }
          : {}),
        ...(retained.url
          ? { url: retained.url }
          : {}),
        ...(retained.assets
          ? { assets: retained.assets }
          : {}),
      })
    },
  }

  const handleMessage = (message: unknown, reply: (message: StubReply) => void) => {
    if (!isStubCall(message))
      return

    const call = message
    switch (call.method) {
      case 'list-models': {
        if (state.failures.listModels) {
          reply({ type: 'error', id: call.id, error: state.failures.listModels })
          return
        }
        // One row per model profile.
        const rows: ModelSummary[] = [
          ...state.models.values(),
        ].map(model => ({
          modelDriverId: driverId,
          modelId: model.modelId,
          profileId: model.profileId,
          name: model.name,
          ...(model.authorName
            ? {
                author: { name: model.authorName },
              }
            : {}),
        }))
        reply({ type: 'result', id: call.id, value: rows })
        return
      }

      case 'deliver': {
        if (state.failures.deliver) {
          reply({ type: 'error', id: call.id, error: state.failures.deliver })
          return
        }

        const envelope = call.envelope
        // The window resolves the target against its own mounts, by surface and purpose.
        const matched = mounts.filter((mount) => {
          if (envelope.target.surface !== undefined && mount.surface !== envelope.target.surface)
            return false
          if (envelope.target.purpose !== undefined && mount.purpose !== envelope.target.purpose)
            return false
          return true
        })

        if (matched.length === 0) {
          reply({
            type: 'result',
            id: call.id,
            value: {
              nonce: envelope.nonce,
              modelDriverId: driverId,
              results: envelope.cues.map(() => ({ status: 'rejected' as const, reason: CueRejection.NO_TARGET })),
              handled: false,
            } satisfies CueAck,
          })
          return
        }

        void (async () => {
          if (state.deliverGate)
            await state.deliverGate

          // The first matching mount answers; combining mounts' outcomes is the driver's choice.
          const answer = await matched[0].handle(envelope)
          if (answer.ok && state.failures.misattributeAck) {
            const ack: CueAck = state.failures.misattributeAck === 'driver'
              ? { ...answer.value, modelDriverId: 'ai.moeru.airi.someone.else' }
              : { ...answer.value, nonce: answer.value.nonce + 1000 }
            reply({ type: 'result', id: call.id, value: ack })
            return
          }
          reply({
            type: 'result',
            id: call.id,
            value: answer.ok
              ? answer.value
              : { failure: answer.error },
          })
        })()
        return
      }

      case 'withdraw': {
        const request = call.request
        const report: CueWithdrawalReport = {
          kind: request.kind,
          results: [
            { outcome: WithdrawalOutcome.EMPTY as CueWithdrawalOutcome },
          ],
          count: 0,
        }
        reply({ type: 'result', id: call.id, value: report })
        return
      }

      case 'query-mount': {
        const answers: MountQueryAnswer[] = mounts
          .filter(mount => matchesSelection(mount, call.selection))
          .map(mount => ({
            kind: 'readiness' as const,
            mountId: 'stub',
            readiness: mount.readiness(),
          }))
        reply({ type: 'result', id: call.id, value: answers })
        return
      }

      case 'command-mount': {
        const answers: MountCommandAnswer[] = mounts
          .filter(mount => matchesSelection(mount, call.selection))
          .map(() => ({ mountId: 'stub' }))
        reply({ type: 'result', id: call.id, value: answers })
      }
    }
  }

  return { runtime, handleMessage }
}

function matchesSelection(mount: StubMount, selection: MountSelection): boolean {
  if (selection.surface !== undefined && mount.surface !== selection.surface)
    return false
  if (selection.purpose !== undefined && mount.purpose !== selection.purpose)
    return false
  return true
}

// ---- The main half: manager ----

/** What one manager half is created with. */
export interface StubManagerOptions {
  state: StubDriverState
  /** The driver identity the manager answers as. Defaults to the harness stub id. */
  driverId?: ModelDriverId
  /** Which specifiers this stub resolves for each entry kind. `null` means "this driver ships none". */
  entries?: Partial<Record<ModelDriverEntryKind, EntrypointResolution>>
}

/** Correlations for the stub's control protocol: process-wide, so a reply matches exactly one call after a restart. */
let nextCallId = 0

/** The factory the registry calls; every answer that needs model data goes through `requestRenderer`. */
export function createStubManagerFactory(options: StubManagerOptions): (handle: RegistryHandle) => ModelDriverManager {
  const { state } = options
  const entries = options.entries ?? {}
  const driverId = options.driverId ?? STUB_DRIVER_ID

  return (handle): ModelDriverManager => {
    const waiting = new Map<number, { key: string, resolve: (value: unknown) => void, reject: (error: ContractFailure) => void }>()
    const handlers = new Set<() => void>()
    /** The channels this manager holds, by `${surface}/${purpose}`; a restarted manager asks the registry again. */
    const channels = new Map<string, ManagerChannel>()

    const channelKey = (surface?: RendererMountSurfaceKind, purpose?: RendererMountPurpose) =>
      `${surface ?? '*'}/${purpose ?? '*'}`

    // One in-flight request per channel, memoized: two concurrent deliveries must not open two pipes.
    const opening = new Map<string, Promise<ContractResult<ManagerChannel>>>()

    const ensureChannel = (
      surface?: RendererMountSurfaceKind,
      purpose?: RendererMountPurpose,
    ): Promise<ContractResult<ManagerChannel>> => {
      const key = channelKey(surface, purpose)
      const existing = channels.get(key)
      if (existing)
        return Promise.resolve(ok(existing))

      const inFlight = opening.get(key)
      if (inFlight)
        return inFlight

      const pending = (async (): Promise<ContractResult<ManagerChannel>> => {
        const requested = await handle.requestRenderer({
          driverId,
          ...(surface
            ? { surface }
            : {}),
          ...(purpose
            ? { purpose }
            : {}),
        })
        if (!requested.ok)
          return fail(ContractFailureCode.DRIVER_UNAVAILABLE, `No renderer could run the stub driver: ${requested.reason}`)

        channels.set(key, requested.channel)
        requested.channel.onMessage((message) => {
          if (!isStubReply(message))
            return
          if (message.type === 'notify') {
            for (const handler of [...handlers])
              handler()
            return
          }
          const waitingCall = waiting.get(message.id)
          if (!waitingCall)
            return
          waiting.delete(message.id)
          if (message.type === 'error')
            waitingCall.reject(message.error)
          else
            waitingCall.resolve(message.value)
        })
        return ok(requested.channel)
      })()

      opening.set(key, pending)
      void pending.finally(() => opening.delete(key))
      return pending
    }

    // The registry owns the channel and reports a dead window; drop the copy and fail what was in flight.
    handle.onChange((change) => {
      if (change.kind !== 'channel-closed')
        return

      const key = channelKey(change.surface, change.purpose)
      if (!channels.has(key))
        return

      channels.delete(key)
      opening.delete(key)

      for (const [id, pending] of [...waiting]) {
        if (pending.key !== key)
          continue
        waiting.delete(id)
        pending.reject({
          code: ContractFailureCode.WINDOW_GONE,
          message: `Window \`${change.windowId}\` closed while a call was in flight`,
        })
      }
    })

    const call = async <T>(
      surface: RendererMountSurfaceKind | undefined,
      purpose: RendererMountPurpose | undefined,
      payload: Record<string, unknown>,
    ): Promise<ContractResult<T>> => {
      const key = channelKey(surface, purpose)
      const channel = await ensureChannel(surface, purpose)
      if (!channel.ok)
        return channel

      const id = nextCallId += 1
      const answer = new Promise<T>((resolve, reject) => {
        waiting.set(id, { key, resolve: resolve as (value: unknown) => void, reject })
      })
      channel.value.send({ type: 'call', id, ...payload })

      try {
        return ok(await answer)
      }
      catch (error) {
        return { ok: false, error: error as ContractFailure }
      }
    }

    return {
      modelDriverId: driverId,

      listModels: () => call<ModelSummary[]>(undefined, undefined, { method: 'list-models' }),

      resolveEntrypoint: async request => ok(entries[request.kind] ?? null),

      async deliver(envelope) {
        if (state.failures.deliver)
          return { ok: false, error: state.failures.deliver }

        const answer = await call<CueAck>(envelope.target.surface, envelope.target.purpose, {
          method: 'deliver',
          envelope,
        })
        if (!answer.ok)
          return answer

        // A load failure arrives as `{ failure }`, not as an ack: it fails the whole send.
        const failure = 'failure' in answer.value ? answer.value.failure : undefined
        if (failure)
          return { ok: false, error: failure as ContractFailure }
        return ok(answer.value)
      },

      async withdraw(request) {
        const answer = await call<CueWithdrawalReport>(request.address?.surface, request.address?.purpose, {
          method: 'withdraw',
          request,
        })
        if (!answer.ok)
          return answer
        return ok({ ...answer.value, kind: request.kind })
      },

      onModelsChanged(handler) {
        handlers.add(handler)
        return () => {
          handlers.delete(handler)
        }
      },

      queryMount: (selection, query) =>
        call<MountQueryAnswer[]>(selection.surface, selection.purpose, {
          method: 'query-mount',
          selection,
          query: query as { kind: 'readiness' },
        }),

      commandMount: selection =>
        call<MountCommandAnswer[]>(selection.surface, selection.purpose, { method: 'command-mount', selection }),
    }
  }
}
