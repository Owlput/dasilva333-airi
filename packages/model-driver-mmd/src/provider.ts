/**
 * The MMD provider entry: the driver's renderer half (RFC 0002 §5.10, §10.2).
 *
 * The adapter starts this module in a window with `startProviderEntry`. It owns the driver's storage, answers
 * the manager's calls over the opaque channel, and is where mounts register so a `deliver` can reach them. The
 * renderer that actually draws MMD is `./mount`; nothing here imports Three, so starting an entry never costs a
 * WebGL context.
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

import type { MMDManagerCall, MMDProviderReply } from './protocol'
import type { StoredMMD } from './storage'

import {
  ActTokenKind,
  ContractFailureCode,
  CueRejection,
  ModelCapabilityKind,
  ModelProfileSaveMode,
} from '@proj-airi/stage-renderer-sdk'

import { importMMDFile, probeMMDFile } from './import-probe'
import { migrateMMDEntry, removeRetainedLegacyEntry, restoreMMDLegacyPayload } from './legacy'
import { MMD_CAPABILITIES, MMD_DRIVER_ID, MMD_MANIFEST } from './manifest'
import {
  publishAllMMDPrompts,
  publishMMDPrompt,
  publishPromptsForCommittedModels,
  recordPromptResolution,
  removeStoredPrompt,
  slotLabel,
} from './prompt'
import { isMMDManagerCall } from './protocol'
import { mmdSession } from './session'
import {
  listModelRecords,
  listMotionRecords,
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

const NO_STORAGE = 'The MMD provider entry is not activated in this window'

function storage(): HostStorageInterface | undefined {
  return mmdSession.hostServices()?.storage
}

function requireStorage(): HostStorageInterface {
  const value = storage()
  if (!value)
    throw new Error(NO_STORAGE)
  return value
}

function descriptorFor(record: StoredMMD): ModelDescriptor {
  return {
    modelDriverId: MMD_DRIVER_ID,
    modelId: record.modelId,
    name: record.name,
    importedAt: record.importedAt,
    byteSize: record.byteSize,
  }
}

function rowsFor(records: StoredMMD[]): ModelSummary[] {
  return records.flatMap(record => record.profiles.map(profile => ({
    modelDriverId: MMD_DRIVER_ID,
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
 * Expressions list by **slot** when one resolved (`smile`, `vowelA`) and by raw name otherwise — those are the
 * keys `applyExpression` accepts (mmd/expressions.ts precedence). Motions are the stored VMDs; a PMX carries
 * no embedded clips, so before any import the motion list is legitimately empty.
 */
function capabilitiesFor(record: StoredMMD): ModelCapabilityDescriptor[] {
  return [
    ...record.morphs.map(morph => ({
      key: morph.slot ?? morph.name,
      kind: ModelCapabilityKind.EXPRESSION,
      label: morph.slot ? slotLabel(morph.slot) : morph.name,
      ...(morph.slot ? { group: ['slot'] } : { group: ['raw'] }),
    })),
    ...record.motions.map(motion => ({
      key: motion.key,
      kind: ModelCapabilityKind.MOTION,
      label: motion.label,
      group: ['custom'],
    })),
  ]
}

const provider: ModelProvider = {
  modelDriverId: MMD_DRIVER_ID,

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
    // Idempotent success: removing what is already gone is the outcome the caller asked for. The retained legacy
    // entry and every stored VMD go with the model — an explicit deletion leaves nothing to revert to, and
    // keeping hidden bytes would make the deletion a lie.
    await removeModelRecord(store, modelId)
    await removeRetainedLegacyEntry(store, modelId)
    mmdSession.notifyModelsChanged()
    return ok(undefined)
  },

  async probe(input) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const probed = await probeMMDFile({
      input,
      storage: store,
      driverId: MMD_DRIVER_ID,
      notify: () => mmdSession.notifyModelsChanged(),
    })
    if (!probed.ok)
      return probed

    // An import that commits ends with a publication for every imported profile: a prompt-capable driver holding
    // a model it has never spoken about is exactly the fault D-10 forbids. Wrapping the commit keeps one code
    // path — the two-phase import and the one-call helper both go through this callback.
    const commit = probed.value.confirmImport
    return ok({
      ...probed.value,
      confirmImport: async (confirm) => {
        const committed = await commit(confirm)
        const services = mmdSession.hostServices()
        if (committed.ok && services) {
          await publishPromptsForCommittedModels(
            services,
            committed.value.entries.filter(entry => entry.result.ok).map(entry => entry.selection.modelId),
            modelId => listMotionRecords(services.storage, modelId),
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
    const custom = await listMotionRecords(store, modelId)
    // Stored motions are namespaced rows (`motion.{motionId}`); a custom record dedupes against them by that key.
    const known = new Set(record.motions.map(motion => motion.key))
    return ok([
      ...capabilitiesFor(record),
      // A motion imported after the last mount's catalogue write is still a capability; the record catches up on
      // the next mount. Listing from storage keeps the vocabulary honest in between.
      ...custom.filter(motion => !known.has(`motion.${motion.motionId}`)).map(motion => ({
        key: motion.name,
        kind: ModelCapabilityKind.MOTION,
        label: `${motion.name} (custom)`,
        group: ['custom'],
      })),
    ])
  },

  async vocabulary(modelId) {
    const store = storage()
    if (!store)
      return fail(ContractFailureCode.DRIVER_UNAVAILABLE, NO_STORAGE)
    const record = await readModelRecord(store, modelId)
    if (!record)
      return ok({ items: [] })
    const custom = await listMotionRecords(store, modelId)
    return ok({
      items: [
        ...record.resolvedSlots.map(slot => ({
          key: slot,
          tokenKind: ActTokenKind.EMOTION,
          label: slotLabel(slot),
        })),
        ...custom.map(motion => ({
          key: motion.name,
          tokenKind: ActTokenKind.MOTION,
          label: motion.name,
        })),
      ],
      instructions: 'Use ACT tokens to change the MMD expression or play a VMD motion.',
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
      return fail(ContractFailureCode.ASSET_MISSING, `No MMD model \`${modelId}\``)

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
    const services = mmdSession.hostServices()
    if (services) {
      await publishMMDPrompt({
        services,
        record,
        profileId,
        custom: await listMotionRecords(services.storage, modelId),
      })
    }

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
    mmdSession.notifyModelsChanged()
    return ok(undefined)
  },
}

// -------------------------------------------------------------------------------------------------
// Cue delivery: the manager's `deliver` call, forwarded to this window's mounts
// -------------------------------------------------------------------------------------------------

async function deliver(envelope: CueEnvelope): Promise<ContractResult<CueAck>> {
  const targets = mmdSession.mountsFor(envelope.target.surface, envelope.target.purpose)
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
      return fail(ContractFailureCode.INTERNAL, `MMD mount \`${target.mountId}\` threw while handling a cue: ${error instanceof Error ? error.message : String(error)}`)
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
    modelDriverId: MMD_DRIVER_ID,
    ...(targets.length === 1 ? { mountId: targets[0].mountId } : {}),
    results: merged,
    handled: merged.every(outcome => outcome.status === 'resolved'),
  })
}

function rejectedAck(envelope: CueEnvelope): CueAck {
  return {
    nonce: envelope.nonce,
    modelDriverId: MMD_DRIVER_ID,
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
  return mmdSession.allMounts()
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
  const mounts = mmdSession.allMounts().filter(mount => matches(mount, selection))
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
 * What the adapter calls for `@proj-airi/model-driver-mmd/provider`.
 *
 * The session is attached before the runtime activates so a call that arrives immediately after startup already
 * finds this window's storage; activation itself is reported through the runtime, not through this function.
 */
export function startProviderEntry(options: DriverEntryStartOptions): DriverProviderEntry {
  mmdSession.attach({ services: options.services, send: options.send })

  const runtime = createRuntime()
  void runtime.activate(options.services).then((report) => {
    if (!report.ok)
      options.services.log.error('mmd', 'Activation failed', report.error)
    else if (report.value.warnings?.length)
      options.services.log.warn('mmd', report.value.warnings.join('; '))
  })

  return {
    onMessage: (message) => {
      if (!isMMDManagerCall(message))
        return
      void handleCall(message, options.send)
    },
    dispose() {
      mmdSession.detach()
    },
  }
}

async function handleCall(call: MMDManagerCall, reply: (message: MMDProviderReply) => void): Promise<void> {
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
        message: `The MMD driver failed to answer \`${call.method}\`: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
  }
}

function createRuntime(): ModelDriverRuntime {
  /** The `onResolution` subscription, so an activate/deactivate cycle never registers the handler twice. */
  let detachPromptResolution: Unsubscribe | undefined

  return {
    manifest: MMD_MANIFEST,
    provider,

    async activate(services: HostServices) {
      // The session is attached by `startProviderEntry`; re-attaching here keeps `activate` meaningful on its
      // own, which is what a harness calls it for (P3-D19).
      mmdSession.attach({ services })

      // The host arbitrated a conflict, or the card carried a snapshot newer than ours: the losing copy was
      // dropped, so record the winner in our own history rather than keep publishing a version the host has
      // already discarded (D26).
      detachPromptResolution?.()
      detachPromptResolution = services.prompt.onResolution(publication => recordPromptResolution(services.storage, publication).then(() => ok(undefined)))

      // D-10: a prompt-capable driver must have published for every model and profile this window can mount.
      // Activation is exactly that moment, and it republishes the stored pair rather than re-authoring it.
      const records = await listModelRecords(services.storage)
      await publishAllMMDPrompts(services, records, modelId => listMotionRecords(services.storage, modelId))

      return { ok: true, value: { warnings: [] } }
    },

    async deactivate() {
      detachPromptResolution?.()
      detachPromptResolution = undefined
      mmdSession.detach()
    },

    // The static record is the honest runtime answer here: every MMD capability this driver declares works
    // with the resources the window already holds (no GPU-tier gating like main's WebGL probe).
    rendererCapabilities: () => ok(MMD_CAPABILITIES),

    async purge() {
      // `purgeAll` wipes the namespace the host gave this driver and nothing else, so the legacy data the
      // migration retained survives, and every other driver's rows are untouched (RFC §5.10).
      await purgeAll(requireStorage())
      mmdSession.notifyModelsChanged()
      return { ok: true, value: undefined }
    },

    migrate: entry => migrateMMDEntry(requireStorage(), entry),
    restoreLegacy: modelId => restoreMMDLegacyPayload(requireStorage(), modelId),
  }
}

/**
 * The one-call import a driver surface (today: the dev route) uses.
 *
 * Kept here rather than exported raw from `import-probe.ts` so the ids, the session notification and the
 * driver's own storage are the caller's only arguments. MMD imports take the file list (a loose PMX plus
 * textures re-packs into one archive), unlike VRM's single binary.
 */
export async function importMMDFromDevRoute(options: {
  files: File[]
  services: HostServices
  modelId: ModelId
  profileId: ModelProfileId
}): Promise<ContractResult<{ name: string }>> {
  return importMMDFile({
    files: options.files,
    storage: options.services.storage,
    driverId: MMD_DRIVER_ID,
    modelId: options.modelId,
    profileId: options.profileId,
    notify: () => mmdSession.notifyModelsChanged(),
  })
}

/** The row list, for a driver surface that wants it without a manager round trip. */
export async function listMMDModels(services: HostServices): Promise<ModelSummary[]> {
  return rowsFor(await listModelRecords(services.storage))
}

/** The one model's stored record, for a mount or a panel. */
export function readMMDModel(modelId: ModelId): Promise<StoredMMD | undefined> {
  return readModelRecord(requireStorage(), modelId)
}

// Re-exported so a surface can name the driver id without importing the manifest separately
// (same surface as the VRM provider).
export { MMD_DRIVER_ID }
