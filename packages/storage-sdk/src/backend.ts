import type { StorageLimits } from './types'

export interface BackendRecord {
  value: Uint8Array | null
  revision: string
  sequence: number
}

export interface BackendHistoryEntry {
  sequence: number
  /** Opaque change-record entries, one per effective mutation. */
  recordEntries: Uint8Array[]
}

export interface BackendState {
  sequence: number
  records: Record<string, BackendRecord>
  history: BackendHistoryEntry[]
  /** Lowest cursor sequence from which history is still complete. */
  historyFloor: number
  meta: Record<string, Uint8Array>
  retention: number | null
}

export type BackendCondition
  = | { key: string, kind: 'absent' }
    | { key: string, kind: 'revision', revision: string }

export type BackendMutation
  = | {
    key: string
    kind: 'put'
    value: Uint8Array
    revision: string
    recordEntry: Uint8Array
  }
  | {
    key: string
    kind: 'delete'
    revision: string
    recordEntry: Uint8Array
  }

export interface BackendCommitRequest {
  conditions: readonly BackendCondition[]
  mutations: readonly BackendMutation[]
}

export interface BackendClearRequest {
  recordEntry: Uint8Array
}

export type BackendCommitResult
  = | { outcome: 'committed', sequence: number, revisions: Record<string, string> }
    | { outcome: 'no-change' }
    | { outcome: 'condition-failed', key?: string }
    | { outcome: 'too-large' }
    | { outcome: 'capacity-exceeded' }
    | { outcome: 'unavailable' }

export type BackendClearResult
  = | { outcome: 'committed', sequence: number, revisions: Record<string, string> }
    | { outcome: 'no-change' }
    | { outcome: 'unavailable' }

export type BackendFailureCode
  = | 'unavailable'
    | 'corrupt'
    | 'too-large'
    | 'capacity-exceeded'
    | 'namespace-missing'
    | 'namespace-exists'

export class StorageBackendError extends Error {
  constructor(readonly code: BackendFailureCode, message?: string) {
    super(message ?? `Storage backend failure: ${code}`)
    this.name = 'StorageBackendError'
  }
}

/**
 * The atomic backend contract. `commit` and `clear` must apply sibling helper
 * results inside one durable transaction; `readState` must return one committed
 * position; `createNamespace`/`writeState` replace the whole namespace state.
 */
export interface StorageBackend {
  limits: (namespaceId: string) => Promise<StorageLimits>
  createNamespace: (namespaceId: string, state: BackendState) => Promise<void>
  readState: (namespaceId: string) => Promise<BackendState>
  writeState: (namespaceId: string, state: BackendState) => Promise<void>
  deleteNamespace: (namespaceId: string) => Promise<void>
  commit: (namespaceId: string, request: BackendCommitRequest) => Promise<BackendCommitResult>
  clear: (namespaceId: string, request: BackendClearRequest) => Promise<BackendClearResult>
  close?: () => void | Promise<void>
}

export function createRecordMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

export function ownRecord<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key)
    ? map[key]
    : undefined
}

export function createEmptyBackendState(retention: number | null = null): BackendState {
  return {
    sequence: 0,
    records: createRecordMap(),
    history: [],
    historyFloor: 0,
    meta: createRecordMap(),
    retention,
  }
}

export function cloneBackendState(state: BackendState): BackendState {
  const records = createRecordMap<BackendRecord>()
  for (const [key, record] of Object.entries(state.records)) {
    records[key] = {
      value: record.value === null
        ? null
        : record.value.slice(),
      revision: record.revision,
      sequence: record.sequence,
    }
  }
  const meta = createRecordMap<Uint8Array>()
  for (const [key, value] of Object.entries(state.meta))
    meta[key] = value.slice()

  return {
    sequence: state.sequence,
    records,
    history: state.history.map(entry => ({
      sequence: entry.sequence,
      recordEntries: entry.recordEntries.map(record => record.slice()),
    })),
    historyFloor: state.historyFloor,
    meta,
    retention: state.retention,
  }
}

export function validateBackendStateLimits(
  state: BackendState,
  limits: StorageLimits,
): 'too-large' | 'capacity-exceeded' | null {
  let used = 0
  for (const record of Object.values(state.records)) {
    if (record.value === null)
      continue
    if (limits.maxRecordBytes !== null && record.value.byteLength > limits.maxRecordBytes)
      return 'too-large'
    used += record.value.byteLength
  }
  if (limits.capacityBytes !== null && used > limits.capacityBytes)
    return 'capacity-exceeded'
  return null
}

export function backendStatesEqual(left: BackendState, right: BackendState): boolean {
  if (
    left.sequence !== right.sequence
    || left.historyFloor !== right.historyFloor
    || left.retention !== right.retention
    || left.history.length !== right.history.length
  ) {
    return false
  }

  const leftRecordKeys = Object.keys(left.records)
  if (leftRecordKeys.length !== Object.keys(right.records).length)
    return false
  for (const key of leftRecordKeys) {
    const leftRecord = ownRecord(left.records, key)
    const rightRecord = ownRecord(right.records, key)
    if (!leftRecord || !rightRecord)
      return false
    if (leftRecord.revision !== rightRecord.revision || leftRecord.sequence !== rightRecord.sequence)
      return false
    if ((leftRecord.value === null) !== (rightRecord.value === null))
      return false
    if (leftRecord.value && rightRecord.value && !bytesEqual(leftRecord.value, rightRecord.value))
      return false
  }

  for (let index = 0; index < left.history.length; index++) {
    const leftEntry = left.history[index]
    const rightEntry = right.history[index]
    if (leftEntry.sequence !== rightEntry.sequence || leftEntry.recordEntries.length !== rightEntry.recordEntries.length)
      return false
    for (let entryIndex = 0; entryIndex < leftEntry.recordEntries.length; entryIndex++) {
      if (!bytesEqual(leftEntry.recordEntries[entryIndex], rightEntry.recordEntries[entryIndex]))
        return false
    }
  }

  const leftMetaKeys = Object.keys(left.meta)
  if (leftMetaKeys.length !== Object.keys(right.meta).length)
    return false
  for (const key of leftMetaKeys) {
    const leftValue = ownRecord(left.meta, key)
    const rightValue = ownRecord(right.meta, key)
    if (!leftValue || !rightValue || !bytesEqual(leftValue, rightValue))
      return false
  }
  return true
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength)
    return false
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index])
      return false
  }
  return true
}

interface HistoryAdvance {
  history: BackendHistoryEntry[]
  historyFloor: number
}

function appendHistory(state: BackendState, sequence: number, recordEntries: Uint8Array[]): HistoryAdvance {
  let history = [
    ...state.history.map(entry => ({
      sequence: entry.sequence,
      recordEntries: entry.recordEntries.map(record => record.slice()),
    })),
    {
      sequence,
      recordEntries: recordEntries.map(record => record.slice()),
    },
  ]

  if (state.retention === null)
    return { history, historyFloor: state.historyFloor }

  if (state.retention === 0)
    history = []
  else if (history.length > state.retention)
    history = history.slice(history.length - state.retention)

  return {
    history,
    historyFloor: Math.max(state.historyFloor, sequence - history.length),
  }
}

export interface BackendCommitApplication {
  result: BackendCommitResult
  state: BackendState
}

export interface BackendClearApplication {
  result: BackendClearResult
  state: BackendState
}

export function applyBackendCommit(
  state: BackendState,
  request: BackendCommitRequest,
  limits: StorageLimits,
): BackendCommitApplication {
  if (!limits.available) {
    return {
      result: { outcome: 'unavailable' },
      state,
    }
  }

  for (const condition of request.conditions) {
    const record = ownRecord(state.records, condition.key)
    if (condition.kind === 'absent') {
      if (record && record.value !== null) {
        return {
          result: { outcome: 'condition-failed', key: condition.key },
          state,
        }
      }
    }
    else if (!record || record.revision !== condition.revision) {
      return {
        result: { outcome: 'condition-failed', key: condition.key },
        state,
      }
    }
  }

  let changeSetBytes = 0
  for (const mutation of request.mutations) {
    if (mutation.kind !== 'put')
      continue
    if (limits.maxRecordBytes !== null && mutation.value.byteLength > limits.maxRecordBytes) {
      return {
        result: { outcome: 'too-large' },
        state,
      }
    }
    changeSetBytes += mutation.value.byteLength
  }
  if (limits.maxChangeSetBytes !== null && changeSetBytes > limits.maxChangeSetBytes) {
    return {
      result: { outcome: 'too-large' },
      state,
    }
  }

  const effective = request.mutations.filter(mutation =>
    mutation.kind === 'put' || (ownRecord(state.records, mutation.key)?.value ?? null) !== null,
  )
  if (effective.length === 0) {
    return {
      result: { outcome: 'no-change' },
      state,
    }
  }

  if (limits.capacityBytes !== null) {
    let used = 0
    for (const record of Object.values(state.records)) {
      if (record.value !== null)
        used += record.value.byteLength
    }
    for (const mutation of effective) {
      const previous = ownRecord(state.records, mutation.key)
      if (previous?.value)
        used -= previous.value.byteLength
      if (mutation.kind === 'put')
        used += mutation.value.byteLength
    }
    if (used > limits.capacityBytes) {
      return {
        result: { outcome: 'capacity-exceeded' },
        state,
      }
    }
  }

  const sequence = state.sequence + 1
  const records = createRecordMap<BackendRecord>()
  for (const [key, record] of Object.entries(state.records))
    records[key] = record

  const revisions = createRecordMap<string>()
  for (const mutation of effective) {
    records[mutation.key] = {
      value: mutation.kind === 'put'
        ? mutation.value.slice()
        : null,
      revision: mutation.revision,
      sequence,
    }
    revisions[mutation.key] = mutation.revision
  }

  const { history, historyFloor } = appendHistory(
    state,
    sequence,
    effective.map(mutation => mutation.recordEntry),
  )

  return {
    result: {
      outcome: 'committed',
      sequence,
      revisions: Object.fromEntries(Object.entries(revisions)),
    },
    state: {
      ...state,
      sequence,
      records,
      history,
      historyFloor,
    },
  }
}

export function applyBackendClear(
  state: BackendState,
  request: BackendClearRequest,
  limits: StorageLimits,
): BackendClearApplication {
  if (!limits.available) {
    return {
      result: { outcome: 'unavailable' },
      state,
    }
  }

  const clearedKeys = Object.entries(state.records)
    .filter(([, record]) => record.value !== null)
    .map(([key]) => key)
  if (clearedKeys.length === 0) {
    return {
      result: { outcome: 'no-change' },
      state,
    }
  }

  const sequence = state.sequence + 1
  const records = createRecordMap<BackendRecord>()
  for (const [key, record] of Object.entries(state.records))
    records[key] = record

  const revisions = createRecordMap<string>()
  for (const key of clearedKeys) {
    const revision = crypto.randomUUID()
    records[key] = { value: null, revision, sequence }
    revisions[key] = revision
  }

  const { history, historyFloor } = appendHistory(state, sequence, [request.recordEntry])
  return {
    result: {
      outcome: 'committed',
      sequence,
      revisions: Object.fromEntries(Object.entries(revisions)),
    },
    state: {
      ...state,
      sequence,
      records,
      history,
      historyFloor,
    },
  }
}
