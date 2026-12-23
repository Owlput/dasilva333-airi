/**
 * The record stores the host owns: models, profiles, pending payloads, tombstones and migration markers.
 * Each is a key space over {@link WindowStorage}; none of them stores model bytes.
 */
import type {
  ContractResult,
  HostModelProfileRecord,
  HostNamedModelRecord,
  ModelId,
  ModelProfileId,
  PendingModelPayload,
} from '../../contract'
import type { WindowStorage } from '../storage'

import { ContractFailureCode } from '../../contract'
import { HOST_STORAGE_KEYS } from './keys'

function failure(code: ContractFailureCode, message: string): { ok: false, error: { code: ContractFailureCode, message: string } } {
  return {
    ok: false,
    error: { code, message },
  }
}

/** Derive the catalog filter key from the fields the filter matches. */
export function buildSearchKey(input: {
  displayName?: string
  tags?: string[]
  groups?: string[]
  extra?: string[]
}): string {
  return [
    input.displayName ?? '',
    ...(input.tags ?? []),
    ...(input.groups ?? []),
    ...(input.extra ?? []),
  ]
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** Apply the derived `searchKey` to a record. */
export function withDerivedSearchKey<T extends { displayName: string, tags?: string[], groups?: string[] }>(record: T): T {
  return {
    ...record,
    searchKey: buildSearchKey(record),
  }
}

/** The named models the host knows, with their annotations. */
export interface ModelRecordStore {
  get: (modelId: ModelId) => Promise<HostNamedModelRecord | undefined>
  has: (modelId: ModelId) => Promise<boolean>
  list: () => Promise<HostNamedModelRecord[]>
  /** Create one record, refusing an existing id with `MODEL_ID_CONFLICT`. */
  create: (record: HostNamedModelRecord) => Promise<ContractResult<HostNamedModelRecord>>
  /** Update the annotation block; upserts. */
  put: (record: HostNamedModelRecord) => Promise<HostNamedModelRecord>
  /** Patch one record in place; returns the new value, or `undefined` when there is no such record. */
  patch: (modelId: ModelId, patch: Partial<Omit<HostNamedModelRecord, 'modelId'>>) => Promise<HostNamedModelRecord | undefined>
  remove: (modelId: ModelId) => Promise<void>
}

/** The profile records the host knows, one model to many profiles. */
export interface ProfileRecordStore {
  get: (profileId: ModelProfileId) => Promise<HostModelProfileRecord | undefined>
  has: (profileId: ModelProfileId) => Promise<boolean>
  list: () => Promise<HostModelProfileRecord[]>
  listForModel: (modelId: ModelId) => Promise<HostModelProfileRecord[]>
  /** Create one profile, refusing an existing id as `INTERNAL`. */
  create: (record: HostModelProfileRecord) => Promise<ContractResult<HostModelProfileRecord>>
  put: (record: HostModelProfileRecord) => Promise<HostModelProfileRecord>
  remove: (profileId: ModelProfileId) => Promise<void>
  /** Drop every profile of one model, for the model-removal path. */
  removeForModel: (modelId: ModelId) => Promise<number>
}

/** The durable "the user deleted this model" markers a catalog reconcile reads. */
export interface TombstoneStore {
  /** Write the durable marker a catalog reconcile reads. */
  mark: (modelId: ModelId) => Promise<void>
  clear: (modelId: ModelId) => Promise<void>
  has: (modelId: ModelId) => Promise<boolean>
  list: () => Promise<ModelId[]>
}

/** Payloads a renderer holds until the host commits them. */
export interface PendingPayloadStore {
  put: (payload: PendingModelPayload) => Promise<PendingModelPayload>
  get: (payloadId: string) => Promise<PendingModelPayload | undefined>
  list: () => Promise<PendingModelPayload[]>
  remove: (payloadId: string) => Promise<void>
}

/** Which models and drivers a migration run has already handled. */
export interface MigrationMarkerStore {
  hasModelMarker: (modelId: ModelId) => Promise<boolean>
  writeModelMarker: (modelId: ModelId) => Promise<void>
  clearModelMarker: (modelId: ModelId) => Promise<void>
  modelMarkers: () => Promise<ModelId[]>
  hasDriverMarker: (driverId: string) => Promise<boolean>
  writeDriverMarker: (driverId: string) => Promise<void>
  clearDriverMarker: (driverId: string) => Promise<void>
  driverMarkers: () => Promise<string[]>
}

/** The five record stores the host core keeps. */
export interface HostRecordStores {
  models: ModelRecordStore
  profiles: ProfileRecordStore
  tombstones: TombstoneStore
  pending: PendingPayloadStore
  markers: MigrationMarkerStore
}

function readList<T>(port: WindowStorage, prefix: string): Promise<T[]> {
  return readAll(port, prefix).then(values => values.map(value => value as T))
}

async function readAll(port: WindowStorage, prefix: string): Promise<unknown[]> {
  const keys = await port.keys(prefix)
  const values = await Promise.all(keys.map(key => port.get(key)))
  return values.filter((value): value is unknown => value !== undefined)
}

/** Every store the host core keeps, over one port. */
export function createHostRecordStores(port: WindowStorage): HostRecordStores {
  const models: ModelRecordStore = {
    get: modelId => port.get<HostNamedModelRecord>(HOST_STORAGE_KEYS.model(modelId)),
    async has(modelId) {
      return (await port.get(HOST_STORAGE_KEYS.model(modelId))) !== undefined
    },
    list: () => readList<HostNamedModelRecord>(port, HOST_STORAGE_KEYS.models),
    async create(record) {
      const key = HOST_STORAGE_KEYS.model(record.modelId)
      if (await port.get(key) !== undefined)
        return failure(ContractFailureCode.MODEL_ID_CONFLICT, `A model record already exists for \`${record.modelId}\``)
      const stored = withDerivedSearchKey(record)
      await port.set(key, stored)
      return { ok: true, value: stored }
    },
    async put(record) {
      const stored = withDerivedSearchKey(record)
      await port.set(HOST_STORAGE_KEYS.model(record.modelId), stored)
      return stored
    },
    async patch(modelId, patch) {
      const current = await port.get<HostNamedModelRecord>(HOST_STORAGE_KEYS.model(modelId))
      if (!current)
        return undefined
      const next = withDerivedSearchKey({
        ...current,
        ...patch,
      })
      await port.set(HOST_STORAGE_KEYS.model(modelId), next)
      return next
    },
    remove: modelId => port.remove(HOST_STORAGE_KEYS.model(modelId)),
  }

  const profiles: ProfileRecordStore = {
    get: profileId => port.get<HostModelProfileRecord>(HOST_STORAGE_KEYS.profile(profileId)),
    async has(profileId) {
      return (await port.get(HOST_STORAGE_KEYS.profile(profileId))) !== undefined
    },
    list: () => readList<HostModelProfileRecord>(port, HOST_STORAGE_KEYS.profiles),
    async listForModel(modelId) {
      const all = await readList<HostModelProfileRecord>(port, HOST_STORAGE_KEYS.profiles)
      return all.filter(profile => profile.modelId === modelId)
    },
    async create(record) {
      const key = HOST_STORAGE_KEYS.profile(record.profileId)
      if (await port.get(key) !== undefined) {
        // There is no `PROFILE_ID_CONFLICT`; a duplicate profile id is a caller bug, so it reports `INTERNAL`.
        return failure(
          ContractFailureCode.INTERNAL,
          `A profile record already exists for \`${record.profileId}\`; profile ids are minted once and never reused`,
        )
      }
      const stored = withDerivedSearchKey(record)
      await port.set(key, stored)
      return { ok: true, value: stored }
    },
    async put(record) {
      const stored = withDerivedSearchKey(record)
      await port.set(HOST_STORAGE_KEYS.profile(record.profileId), stored)
      return stored
    },
    remove: profileId => port.remove(HOST_STORAGE_KEYS.profile(profileId)),
    async removeForModel(modelId) {
      const owned = await profiles.listForModel(modelId)
      await Promise.all(owned.map(profile => port.remove(HOST_STORAGE_KEYS.profile(profile.profileId))))
      return owned.length
    },
  }

  const tombstones: TombstoneStore = {
    mark: modelId => port.set(HOST_STORAGE_KEYS.deleted(modelId), true),
    clear: modelId => port.remove(HOST_STORAGE_KEYS.deleted(modelId)),
    async has(modelId) {
      return (await port.get(HOST_STORAGE_KEYS.deleted(modelId))) !== undefined
    },
    async list() {
      const keys = await port.keys(HOST_STORAGE_KEYS.deletedRoot)
      return keys.map(key => key.slice(HOST_STORAGE_KEYS.deletedRoot.length)).sort()
    },
  }

  const pending: PendingPayloadStore = {
    put: async (payload) => {
      await port.set(HOST_STORAGE_KEYS.pending(payload.payloadId), payload)
      return payload
    },
    get: payloadId => port.get<PendingModelPayload>(HOST_STORAGE_KEYS.pending(payloadId)),
    list: () => readList<PendingModelPayload>(port, HOST_STORAGE_KEYS.pendingRoot),
    remove: payloadId => port.remove(HOST_STORAGE_KEYS.pending(payloadId)),
  }

  const markers: MigrationMarkerStore = {
    async hasModelMarker(modelId) {
      return (await port.get(HOST_STORAGE_KEYS.modelMigrationMarker(modelId))) !== undefined
    },
    writeModelMarker: modelId => port.set(HOST_STORAGE_KEYS.modelMigrationMarker(modelId), true),
    clearModelMarker: modelId => port.remove(HOST_STORAGE_KEYS.modelMigrationMarker(modelId)),
    async modelMarkers() {
      const keys = await port.keys(HOST_STORAGE_KEYS.modelMigrationMarkers)
      return keys.map(key => key.slice(HOST_STORAGE_KEYS.modelMigrationMarkers.length)).sort()
    },
    async hasDriverMarker(driverId) {
      return (await port.get(HOST_STORAGE_KEYS.driverMigrationMarker(driverId))) !== undefined
    },
    writeDriverMarker: driverId => port.set(HOST_STORAGE_KEYS.driverMigrationMarker(driverId), true),
    clearDriverMarker: driverId => port.remove(HOST_STORAGE_KEYS.driverMigrationMarker(driverId)),
    async driverMarkers() {
      const keys = await port.keys(HOST_STORAGE_KEYS.driverMigrationMarkers)
      return keys.map(key => key.slice(HOST_STORAGE_KEYS.driverMigrationMarkers.length)).sort()
    },
  }

  return {
    models,
    profiles,
    tombstones,
    pending,
    markers,
  }
}
