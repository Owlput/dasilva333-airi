/**
 * The Spine provider entry: the driver's renderer half (RFC 0002 §5.10, §10.2).
 *
 * Structurally the MMD provider — same calls, same channel handling, same activation obligations. What differs
 * is that this format has no companion stores to sweep on delete or motion records to union into vocabularies:
 * one archive row carries everything the model is, and the runtime catalogue (animations/skins/emotions)
 * lives on that row. Nothing here imports a spine runtime; starting an entry never costs a WebGL context.
 */
import type {
  ContractResult,
  CueAck,
  CueEnvelope,
  CueOutcome,
  CueWithdrawalReport,
  DriverEntryStartOptions,
  DriverProviderEntry,
  HostServices,
  HostStorageInterface,
  ModelCapabilityDescriptor,
  ModelDescriptor,
  ModelDriverRuntime,
  ModelId,
  ModelProfileDescriptor,
  ModelProfileId,
  ModelProfileSaveOptions,
  ModelProvider,
  ModelSummary,
  MountCommand,
  MountCommandAnswer,
  MountQuery,
  MountQueryAnswer,
  MountSelection,
  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

import type { SpineManagerCall, SpineProviderReply } from './protocol'
import type { StoredSpine } from './storage'

import {
  ActTokenKind,
  ContractFailureCode,
  CueRejection,
  ModelCapabilityKind,
  ModelProfileSaveMode,
} from '@proj-airi/stage-renderer-sdk'

import { importSpineFile, probeSpineFile } from './import-probe'
import { migrateSpineEntry, removeRetainedLegacyEntry, restoreSpineLegacyPayload } from './legacy'
import { SPINE_CAPABILITIES, SPINE_DRIVER_ID, SPINE_MANIFEST } from './manifest'
import {
  emotionLabel,
  publishAllSpinePrompts,
  publishPromptsForCommittedModels,
  publishSpinePrompt,
  recordPromptResolution,
  removeStoredPrompt,
} from './prompt'
import { isSpineManagerCall } from './protocol'
import { spineSession } from './session'
import { EMOTION_ANIMATIONS } from './spine/animations'
import {
  listModelRecords,
  purgeAll,
  readModelRecord,
  readProfile,
  removeModelRecord,
  removeProfile as removeStoredProfile,
  writeModelRecord,
  writeProfile,
} from './storage'

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
const fail = (code: ContractFailureCode, message: string): ContractResult<never> => ({ ok: false, error: { code, message } })

const NO_STORAGE = 'The Spine provider entry is not activated in this window'

function storage(): HostStorageInterface | undefined {
  return spineSession.hostServices()?.storage
}

function requireStorage(): HostStorageInterface {
  const value = storage()
  if (!value)
    throw new Error(NO_STORAGE)
  return value
}

function descriptorFor(record: StoredSpine): ModelDescriptor {
  return {
    modelDriverId: SPINE_DRIVER_ID,
    modelId: record.modelId,
    name: record.name,
    importedAt: record.importedAt,
    byteSize: record.byteSize,
  }
}

function rowsFor(records: StoredSpine[]): ModelSummary[] {
  return records.flatMap(record => record.profiles.map(profile => ({
    modelDriverId: SPINE_DRIVER_ID,
    modelId: record.modelId,
    profileId: profile.profileId,
    name: record.name,
    profileName: profile.name,
    // The mount wrote this once it had rendered the model (D-8); a row without one is a model nobody has seen yet.
    ...(record.preview ? { preview: record.preview } : {}),
    byteSize: record.byteSize,
    importedAt: record.importedAt,
  })))
}

/**
 * What a model can perform, from the catalogue the first mount discovered (caps.runtime).
 *
 * Expressions list by **emotion key** (what `applyExpression` resolves through the animation table);
 * animations are motions by their raw skeleton names; skins and variants are outfit state addressed like
 * profiles (the contract's `PROFILE` kind covers outfits) so a mapping surface can name them. Before any
 * mount has loaded the model these lists are legitimately empty — the probe never parses a skeleton.
 */
function capabilitiesFor(record: StoredSpine): ModelCapabilityDescriptor[] {
  return [
    ...record.resolvedEmotions.map(emotion => ({
      key: emotion,
      kind: ModelCapabilityKind.EXPRESSION,
      label: emotionLabel(emotion),
      ...(EMOTION_ANIMATIONS[emotion as keyof typeof EMOTION_ANIMATIONS]
        ? { meta: { animation: EMOTION_ANIMATIONS[emotion as keyof typeof EMOTION_ANIMATIONS] } }
        : {}),
    })),
    ...record.animations.map(animation => ({
      key: animation.name,
      kind: ModelCapabilityKind.MOTION,
      label: animation.name,
      ...(animation.durationMs !== undefined ? { meta: { durationMs: animation.durationMs } } : {}),
    })),
    ...record.skins.map(skin => ({
      key: skin,
      kind: ModelCapabilityKind.PROFILE,
      label: skin,
      group: ['skin'],
    })),
    ...record.variants.map(variant => ({
      key: variant.name,
      kind: ModelCapabilityKind.PROFILE,
      label: variant.name,
      group: ['variant'],
    })),
  ]
}

const provider: ModelProvider = {
  modelDriverId: SPINE_DRIVER_ID,

  async list(): Promise<ContractResult<ModelDescriptor[]>> {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const records = await listModelRecords(store)
    return ok(records.map(descriptorFor))
  },

  async remove(modelId) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    // Idempotent success: removing what is already gone is the outcome the caller asked for. The retained
    // legacy entry goes with the model — an explicit deletion leaves nothing to revert to, and keeping hidden
    // bytes would make the deletion a lie.
    await removeModelRecord(store, modelId)
    await removeRetainedLegacyEntry(store, modelId)
    spineSession.notifyModelsChanged()
    return ok(undefined)
  },

  async probe(input) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const probed = await probeSpineFile({
      input,
      storage: store,
      driverId: SPINE_DRIVER_ID,
      notify: () => spineSession.notifyModelsChanged(),
    })
    if (!probed.ok)
      return probed

    // An import that commits ends with a publication for every imported profile (D-10). Wrapping the commit
    // keeps one code path — the two-phase import and the one-call helper both go through this callback.
    const commit = probed.value.confirmImport
    return ok({
      ...probed.value,
      confirmImport: async (confirm) => {
        const committed = await commit(confirm)
        const services = spineSession.hostServices()
        if (committed.ok && services) {
          await publishPromptsForCommittedModels(
            services,
            committed.value.entries.filter(entry => entry.result.ok).map(entry => entry.selection.modelId),
          )
        }
        return committed
      },
    })
  },

  async modelCapabilities(modelId) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const record = await readModelRecord(store, modelId)
    // An unknown model is "nothing to enumerate", not a failure: the host never reads `ok: false` as "none".
    if (!record)
      return ok([])
    return ok(capabilitiesFor(record))
  },

  async vocabulary(modelId) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const record = await readModelRecord(store, modelId)
    if (!record)
      return ok({ items: [] })
    return ok({
      items: [
        ...record.resolvedEmotions.map(emotion => ({
          key: emotion,
          tokenKind: ActTokenKind.EMOTION,
          label: emotionLabel(emotion),
        })),
        ...record.animations.map(animation => ({
          key: animation.name,
          tokenKind: ActTokenKind.MOTION,
          label: animation.name,
        })),
      ],
      instructions: 'Use ACT tokens to change the Spine expression or play an animation.',
    })
  },

  async listProfiles(modelId): Promise<ContractResult<ModelProfileDescriptor[]>> {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const record = await readModelRecord(store, modelId)
    return ok(record ? record.profiles.map(profile => ({ profileId: profile.profileId, name: profile.name })) : [])
  },

  async saveProfile(modelId, profileId, options: ModelProfileSaveOptions) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)

    const record = await readModelRecord(store, modelId)
    if (!record)
      return fail(ContractFailureCode.ASSET_MISSING, `No Spine model \`${modelId}\``)

    const existing = await readProfile(store, modelId, profileId)
    if (options.mode === ModelProfileSaveMode.CREATE_IF_NOT_EXISTS && existing)
      return ok({ profileId, name: existing.name })

    const name = options.name ?? existing?.name ?? 'Default'
    await writeProfile(store, modelId, { profileId, name, body: existing?.body ?? {} })

    if (!record.profiles.some(profile => profile.profileId === profileId)) {
      record.profiles.push({ profileId, name })
      await writeModelRecord(store, record)
    }

    // A profile is a new address for a prompt, so it gets a publication now rather than a fault until the next
    // activation. No services means no entry in this window, and the next activation publishes instead.
    const services = spineSession.hostServices()
    if (services)
      await publishSpinePrompt({ services, record, profileId })

    // A profile is saveable with no mount: the body here is driver state, not a live renderer's state (D-9).
    return ok({ profileId, name })
  },

  async removeProfile(modelId, profileId) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)

    await removeStoredProfile(store, modelId, profileId)
    // The prompt is per profile, so it goes with it rather than outliving the address it described (D5).
    await removeStoredPrompt(store, modelId, profileId)
    const record = await readModelRecord(store, modelId)
    if (record) {
      record.profiles = record.profiles.filter(profile => profile.profileId !== profileId)
      await writeModelRecord(store, record)
    }
    spineSession.notifyModelsChanged()
    return ok(undefined)
  },
}

// -------------------------------------------------------------------------------------------------
// Cue delivery: the manager's `deliver` call, forwarded to this window's mounts
// -------------------------------------------------------------------------------------------------

async function deliver(envelope: CueEnvelope): Promise<ContractResult<CueAck>> {
  const targets = spineSession.mountsFor(envelope.target.surface, envelope.target.purpose)
  if (targets.length === 0)
    return ok(rejectedAck(envelope))

  const merged: CueOutcome[] = envelope.cues.map(() => ({ status: 'rejected', reason: CueRejection.NO_TARGET }))
  let lastError: { code: ContractFailureCode, message: string } | undefined

  for (const target of targets) {
    let answer: ContractResult<CueAck>
    try {
      answer = await target.sink.handle(envelope)
    }
    catch (error) {
      return fail(ContractFailureCode.INTERNAL, `Spine mount \`${target.mountId}\` threw while handling a cue: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!answer.ok) {
      lastError = answer.error
      continue
    }
    answer.value.results.forEach((outcome, index) => {
      // First resolved outcome wins per slot; a rejection from one mount does not hide another mount's work.
      if (outcome.status === 'resolved' || merged[index].status !== 'resolved')
        merged[index] = outcome
    })
  }

  if (merged.every(outcome => outcome.status === 'rejected') && lastError)
    return { ok: false, error: lastError }

  return ok({
    nonce: envelope.nonce,
    modelDriverId: SPINE_DRIVER_ID,
    ...(targets.length === 1 ? { mountId: targets[0].mountId } : {}),
    results: merged,
    handled: merged.every(outcome => outcome.status === 'resolved'),
  })
}

function rejectedAck(envelope: CueEnvelope): CueAck {
  return {
    nonce: envelope.nonce,
    modelDriverId: SPINE_DRIVER_ID,
    results: envelope.cues.map(() => ({ status: 'rejected', reason: CueRejection.NO_TARGET })),
    handled: false,
  }
}

function matches(mount: { surface: string, purpose: string }, selection: MountSelection): boolean {
  if (selection.surface !== undefined && mount.surface !== selection.surface)
    return false
  if (selection.purpose !== undefined && mount.purpose !== selection.purpose)
    return false
  return true
}

async function queryMount(selection: MountSelection, query: MountQuery): Promise<MountQueryAnswer[]> {
  return spineSession.allMounts()
    .filter(mount => matches(mount, selection))
    .map((mount) => {
      if (query.kind === 'readiness')
        return { kind: 'readiness' as const, mountId: mount.mountId, readiness: mount.readiness() }
      if (query.kind === 'occupiesPoint')
        return { kind: 'occupiesPoint' as const, mountId: mount.mountId, occupies: mount.occupiesPoint(query.point) }
      return { kind: 'hitTest' as const, mountId: mount.mountId, area: mount.hitTest(query.point) }
    })
}

async function commandMount(selection: MountSelection, command: MountCommand): Promise<MountCommandAnswer[]> {
  const mounts = spineSession.allMounts().filter(mount => matches(mount, selection))
  for (const mount of mounts) {
    if (command.kind === 'stopAll')
      mount.stopAll()
    else
      mount.dispose(command.strategy)
  }
  return mounts.map(mount => ({ mountId: mount.mountId }))
}

// -------------------------------------------------------------------------------------------------
// The entry
// -------------------------------------------------------------------------------------------------

/**
 * What the adapter calls for `@proj-airi/model-driver-spine/provider`.
 *
 * The session is attached before the runtime activates so a call that arrives immediately after startup
 * already finds this window's storage; activation itself is reported through the runtime, not here.
 */
export function startProviderEntry(options: DriverEntryStartOptions): DriverProviderEntry {
  spineSession.attach({ services: options.services, send: options.send })

  const runtime = createRuntime()
  void runtime.activate(options.services).then((report) => {
    if (!report.ok)
      options.services.log.error('spine', 'Activation failed', report.error)
    else if (report.value.warnings?.length)
      options.services.log.warn('spine', report.value.warnings.join('; '))
  })

  return {
    onMessage: (message) => {
      if (!isSpineManagerCall(message))
        return
      void handleCall(message, options.send)
    },
    dispose() {
      spineSession.detach()
    },
  }
}

async function handleCall(call: SpineManagerCall, reply: (message: SpineProviderReply) => void): Promise<void> {
  try {
    switch (call.method) {
      case 'list-models': {
        const store = storage()
        if (!store) {
          reply({ type: 'error', id: call.id, error: { code: ContractFailureCode.DRIVER_UNAVAILABLE, message: NO_STORAGE } })
          return
        }
        const records = await listModelRecords(store)
        reply({ type: 'result', id: call.id, value: rowsFor(records) })
        return
      }

      case 'deliver': {
        const answer = await deliver(call.envelope)
        // A broken load is the whole send's error, so it travels as `{ failure }` inside a result and the
        // manager turns it back into `ok: false`. Everything else is a normal ack.
        reply({
          type: 'result',
          id: call.id,
          value: answer.ok ? answer.value : { failure: answer.error },
        })
        return
      }

      case 'withdraw': {
        // This driver applies cues immediately and queues nothing, so there is nothing left to withdraw.
        const report: CueWithdrawalReport = { kind: call.request.kind, results: [], count: 0 }
        reply({ type: 'result', id: call.id, value: report })
        return
      }

      case 'query-mount': {
        reply({ type: 'result', id: call.id, value: await queryMount(call.selection, call.query) })
        return
      }

      case 'command-mount': {
        reply({ type: 'result', id: call.id, value: await commandMount(call.selection, call.command) })
      }
    }
  }
  catch (error) {
    reply({
      type: 'error',
      id: call.id,
      error: {
        code: ContractFailureCode.INTERNAL,
        message: `The Spine driver failed to answer \`${call.method}\`: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
  }
}

function createRuntime(): ModelDriverRuntime {
  /** The `onResolution` subscription, so an activate/deactivate cycle never registers the handler twice. */
  let detachPromptResolution: Unsubscribe | undefined

  return {
    manifest: SPINE_MANIFEST,
    provider,

    async activate(services: HostServices) {
      // The session is attached by `startProviderEntry`; re-attaching here keeps `activate` meaningful on its
      // own, which is what a harness calls it for (P3-D19).
      spineSession.attach({ services })

      // D26: the host arbitrated a conflict, or the card carried a newer snapshot — record the winner rather
      // than keep publishing a version the host has already discarded.
      detachPromptResolution?.()
      detachPromptResolution = services.prompt.onResolution(publication => recordPromptResolution(services.storage, publication).then(() => ok(undefined)))

      // D-10: a prompt-capable driver must have published for every model and profile this window can mount.
      const records = await listModelRecords(services.storage)
      await publishAllSpinePrompts(services, records)

      const warnings: string[] = []
      for (const record of records) {
        if (record.spineVersion !== undefined && !['4.0', '4.1', '4.2'].includes(record.spineVersion))
          warnings.push(`Model \`${record.name}\` reports Spine ${record.spineVersion}; no runtime for it ships in this driver`)
      }
      return { ok: true, value: { warnings } }
    },

    async deactivate() {
      detachPromptResolution?.()
      detachPromptResolution = undefined
      spineSession.detach()
    },

    // The static record is the honest runtime answer here: every Spine capability this driver declares works
    // with the resources the window already holds (no GPU-tier gating like main's WebGL probe).
    rendererCapabilities: () => ok(SPINE_CAPABILITIES),

    async purge() {
      // `purgeAll` wipes the namespace the host gave this driver and nothing else, so the legacy data the
      // migration retained survives, and every other driver's rows are untouched (RFC §5.10).
      await purgeAll(requireStorage())
      spineSession.notifyModelsChanged()
      return { ok: true, value: undefined }
    },

    migrate: entry => migrateSpineEntry(requireStorage(), entry),
    restoreLegacy: modelId => restoreSpineLegacyPayload(requireStorage(), modelId),
  }
}

/**
 * The one-call import a driver surface (today: the dev route) uses.
 *
 * Kept here rather than exported raw from `import-probe.ts` so the ids, the session notification and the
 * driver's own storage are the caller's only arguments. Spine imports take the file list (a loose skeleton
 * with its atlas re-packs into one archive), like MMD and unlike VRM's single binary.
 */
export async function importSpineFromDevRoute(options: {
  files: File[]
  services: HostServices
  modelId: ModelId
  profileId: ModelProfileId
}): Promise<ContractResult<{ name: string }>> {
  return importSpineFile({
    files: options.files,
    storage: options.services.storage,
    driverId: SPINE_DRIVER_ID,
    modelId: options.modelId,
    profileId: options.profileId,
    notify: () => spineSession.notifyModelsChanged(),
  })
}

/** The row list, for a driver surface that wants it without a manager round trip. */
export async function listSpineModels(services: HostServices): Promise<ModelSummary[]> {
  return rowsFor(await listModelRecords(services.storage))
}

/** The one model's stored record, for a mount or a panel. */
export function readSpineModel(modelId: ModelId): Promise<StoredSpine | undefined> {
  return readModelRecord(requireStorage(), modelId)
}

// Re-exported so a surface can name the driver id without importing the manifest separately.
export { SPINE_DRIVER_ID }
