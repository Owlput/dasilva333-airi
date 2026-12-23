import type { BackendCondition, BackendHistoryEntry, BackendMutation, BackendState, StorageBackend } from './backend'
import type { SecureKeyring } from './crypto'
import type {
  ChangeEntry,
  ChangeRecord,
  ChangeSet,
  ChangesResult,
  CommitResult,
  DeniedOutcome,
  LimitsResult,
  ListResult,
  MoveOutcome,
  ReadChangesOptions,
  ReadResult,
  SnapshotResult,
  StorageCondition,
  StorageEntry,
  StorageHandle,
  StorageLimits,
  StorageObserver,
  StorageUse,
  UnavailableOutcome,
} from './types'

import { errorMessageFrom } from '@moeru/std'

import {
  backendStatesEqual,
  cloneBackendState,
  createEmptyBackendState,
  ownRecord,
  StorageBackendError,
  validateBackendStateLimits,
} from './backend'
import { deriveSecureKeyring, openBytes, protectName, revealName, sealBytes } from './crypto'
import { base64UrlToBytes, bytesToBase64Url, decodeUtf8Strict, encodeUtf8 } from './encoding'
import {
  decodeRecordEntry,
  encodeRecordEntry,
  isSecureState,
  META_EPOCH,
  readEpoch,
  rekeySecureState,
  secureStateFromPlain,
  verifySecureKey,
} from './secure-state'

const CURSOR_PREFIX = 'airi.storage.v1.'

export type StorageHostErrorCode
  = | 'namespace-not-found'
    | 'namespace-exists'
    | 'backend-not-found'
    | 'namespace-secure'
    | 'namespace-not-secure'
    | 'key-unavailable'
    | 'invalid-key'
    | 'denied'
    | 'unavailable'
    | 'corrupt'
    | 'invalid-request'
    | 'moving'
    | 'capacity-exceeded'
    | 'too-large'

export class StorageHostError extends Error {
  constructor(readonly code: StorageHostErrorCode, message?: string) {
    super(message ?? `Storage host failure: ${code}`)
    this.name = 'StorageHostError'
  }
}

export interface StorageHostOptions {
  backends: Record<string, StorageBackend>
}

export interface CreateNamespaceOptions {
  backend: string
  id?: string
  retention?: number | null
  secure?: { key: Uint8Array }
}

export interface OpenNamespaceOptions {
  id: string
  backend: string
}

export interface StorageHost {
  createNamespace: (options: CreateNamespaceOptions) => Promise<{ id: string }>
  openNamespace: (options: OpenNamespaceOptions) => Promise<{ id: string }>
  issueHandle: (namespaceId: string, uses: readonly StorageUse[]) => StorageHandle
  revokeHandle: (handle: StorageHandle) => void
  unlock: (namespaceId: string, key: Uint8Array) => Promise<boolean>
  lock: (namespaceId: string) => void
  changeKey: (namespaceId: string, key: Uint8Array) => Promise<void>
  promoteNamespace: (namespaceId: string, key: Uint8Array) => Promise<{ id: string }>
  moveNamespace: (namespaceId: string, backend: string) => Promise<MoveOutcome>
  destroyNamespace: (namespaceId: string) => Promise<void>
}

interface HandleState {
  runtime: NamespaceRuntime
  uses: Set<StorageUse>
  revoked: boolean
}

interface ObserverEntry {
  handle: HandleState
  listener: StorageObserver
}

interface NamespaceRuntime {
  id: string
  backendName: string
  backend: StorageBackend
  epoch: string
  retention: number | null
  secure: boolean
  key: Uint8Array | undefined
  keyring: SecureKeyring | undefined
  status: 'active' | 'moving' | 'destroyed'
  handles: Set<HandleState>
  observers: Set<ObserverEntry>
  inFlight: number
  drainWaiters: Set<() => void>
}

type GateOutcome = DeniedOutcome | UnavailableOutcome

type OperationGate
  = | {
    ok: true
    runtime: NamespaceRuntime
    keyring: SecureKeyring | undefined
    release: () => void
  }
  | { ok: false, outcome: GateOutcome }

interface NormalizedMutation {
  key: string
  kind: 'put' | 'delete'
  value?: Uint8Array
}

interface NormalizedChangeSet {
  conditions: StorageCondition[]
  mutations: NormalizedMutation[]
}

function beginHandleOperation(handle: HandleState, use: StorageUse | null): OperationGate {
  const runtime = handle.runtime
  if (handle.revoked || runtime.status === 'destroyed') {
    return {
      ok: false,
      outcome: { outcome: 'denied' },
    }
  }
  if (use !== null && !handle.uses.has(use)) {
    return {
      ok: false,
      outcome: { outcome: 'denied' },
    }
  }
  if (runtime.status === 'moving') {
    return {
      ok: false,
      outcome: { outcome: 'unavailable' },
    }
  }
  if (runtime.secure && !runtime.keyring) {
    return {
      ok: false,
      outcome: { outcome: 'unavailable' },
    }
  }

  runtime.inFlight += 1
  let released = false
  return {
    ok: true,
    runtime,
    keyring: runtime.keyring,
    release() {
      if (released)
        return
      released = true
      runtime.inFlight -= 1
      if (runtime.inFlight !== 0)
        return
      const waiters = runtime.drainWaiters
      runtime.drainWaiters = new Set()
      for (const resolve of waiters)
        resolve()
    },
  }
}

function waitForDrain(runtime: NamespaceRuntime): Promise<void> {
  if (runtime.inFlight === 0)
    return Promise.resolve()
  return new Promise(resolve => runtime.drainWaiters.add(resolve))
}

function notifyObservers(runtime: NamespaceRuntime): void {
  for (const observer of [...runtime.observers]) {
    try {
      const result = (observer.listener as () => unknown)()
      if (result && typeof (result as PromiseLike<unknown>).then === 'function')
        void Promise.resolve(result).catch(() => {})
    }
    catch {
      // An observer cannot alter or fail a committed change.
    }
  }
}

function readFailureFrom(error: unknown): DeniedOutcome | UnavailableOutcome | { outcome: 'corrupt' } {
  if (error instanceof StorageBackendError && error.code === 'corrupt')
    return { outcome: 'corrupt' }
  return { outcome: 'unavailable' }
}

function commitFailureFrom(error: unknown, submitted: boolean): CommitResult {
  if (error instanceof StorageBackendError) {
    if (error.code === 'corrupt')
      return { outcome: 'corrupt' }
    if (error.code === 'too-large')
      return { outcome: 'too-large' }
    if (error.code === 'capacity-exceeded')
      return { outcome: 'capacity-exceeded' }
    return { outcome: 'unavailable' }
  }
  return submitted
    ? { outcome: 'unknown' }
    : { outcome: 'unavailable' }
}

function invalidRequest(message: string): never {
  throw new StorageHostError('invalid-request', message)
}

function normalizeChangeSet(changeSet: ChangeSet): NormalizedChangeSet {
  if (typeof changeSet !== 'object' || changeSet === null)
    invalidRequest('A change set must be an object')
  const rawConditions = changeSet.conditions ?? []
  const rawPuts = changeSet.puts ?? []
  const rawDeletes = changeSet.deletes ?? []
  if (!Array.isArray(rawConditions) || !Array.isArray(rawPuts) || !Array.isArray(rawDeletes))
    invalidRequest('Change set fields must be arrays')

  const mutatedKeys = new Set<string>()
  const mutations: NormalizedMutation[] = []

  for (const put of rawPuts) {
    if (typeof put !== 'object' || put === null || typeof put.key !== 'string' || !(put.value instanceof Uint8Array))
      invalidRequest('A put names a string key and a byte value')
    if (mutatedKeys.has(put.key))
      invalidRequest(`A change set names more than one mutation for key: ${put.key}`)
    mutatedKeys.add(put.key)
    mutations.push({
      key: put.key,
      kind: 'put',
      value: put.value.slice(),
    })
  }

  for (const key of rawDeletes) {
    if (typeof key !== 'string')
      invalidRequest('A delete names a string key')
    if (mutatedKeys.has(key))
      invalidRequest(`A change set names more than one mutation for key: ${key}`)
    mutatedKeys.add(key)
    mutations.push({ key, kind: 'delete' })
  }

  const conditionedKeys = new Set<string>()
  const conditions: StorageCondition[] = []
  for (const condition of rawConditions) {
    if (typeof condition !== 'object' || condition === null || typeof condition.key !== 'string')
      invalidRequest('A condition names a string key')
    if (conditionedKeys.has(condition.key))
      invalidRequest(`A change set states more than one condition for key: ${condition.key}`)
    conditionedKeys.add(condition.key)

    if ('absent' in condition && condition.absent === true) {
      conditions.push({ key: condition.key, absent: true })
    }
    else if ('revision' in condition && typeof condition.revision === 'string') {
      conditions.push({ key: condition.key, revision: condition.revision })
    }
    else {
      invalidRequest('A condition states absence or an observed revision')
    }
  }

  return { conditions, mutations }
}

function encodeCursor(namespaceId: string, epoch: string, sequence: number): string {
  const payload = JSON.stringify({ n: namespaceId, e: epoch, s: sequence })
  return `${CURSOR_PREFIX}${bytesToBase64Url(encodeUtf8(payload))}`
}

function decodeCursor(cursor: string): { namespaceId: string, epoch: string, sequence: number } | null {
  if (typeof cursor !== 'string' || !cursor.startsWith(CURSOR_PREFIX))
    return null
  const bytes = base64UrlToBytes(cursor.slice(CURSOR_PREFIX.length))
  if (!bytes)
    return null
  const text = decodeUtf8Strict(bytes)
  if (!text)
    return null
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (typeof parsed.n !== 'string' || typeof parsed.e !== 'string')
      return null
    if (typeof parsed.s !== 'number' || !Number.isInteger(parsed.s) || parsed.s < 0)
      return null
    return { namespaceId: parsed.n, epoch: parsed.e, sequence: parsed.s }
  }
  catch {
    return null
  }
}

async function decodeVisibleEntries(
  runtime: NamespaceRuntime,
  keyring: SecureKeyring | undefined,
  state: BackendState,
): Promise<StorageEntry[] | null> {
  const entries: StorageEntry[] = []
  for (const [storedKey, record] of Object.entries(state.records)) {
    if (record.value === null)
      continue
    let key = storedKey
    let value: Uint8Array | null = record.value
    if (runtime.secure) {
      const revealed = await revealName(keyring!, storedKey)
      if (revealed === null)
        return null
      key = revealed
      value = await openBytes(keyring!, record.value)
      if (value === null)
        return null
    }
    entries.push({
      key,
      value: value.slice(),
      revision: record.revision,
    })
  }
  entries.sort((left, right) => left.key < right.key
    ? -1
    : left.key > right.key
      ? 1
      : 0)
  return entries
}

async function decodeHistoryEntry(
  runtime: NamespaceRuntime,
  keyring: SecureKeyring | undefined,
  entry: BackendHistoryEntry,
): Promise<ChangeRecord | null> {
  const decoded = []
  for (const storedEntry of entry.recordEntries) {
    let plaintext: Uint8Array | null = storedEntry
    if (runtime.secure) {
      plaintext = await openBytes(keyring!, storedEntry)
      if (plaintext === null)
        return null
    }
    const parsed = decodeRecordEntry(plaintext)
    if (!parsed)
      return null
    decoded.push(parsed)
  }
  if (decoded.length === 0)
    return null
  if (decoded.length === 1 && decoded[0].kind === 'clear')
    return { sequence: entry.sequence, kind: 'clear' }

  const entries: ChangeEntry[] = []
  for (const parsed of decoded) {
    if (parsed.kind === 'clear')
      return null
    entries.push({ key: parsed.key, kind: parsed.kind, revision: parsed.revision })
  }
  return { sequence: entry.sequence, kind: 'change', entries }
}

async function protectRecordEntry(
  keyring: SecureKeyring | undefined,
  entry: { key: string, kind: 'put' | 'delete', revision: string } | { kind: 'clear' },
): Promise<Uint8Array> {
  const plaintext = encodeRecordEntry(entry)
  return keyring
    ? sealBytes(keyring, plaintext)
    : plaintext
}

class StorageHandleImpl implements StorageHandle {
  constructor(readonly state: HandleState) {}

  async read(key: string): Promise<ReadResult> {
    const gate = beginHandleOperation(this.state, 'read')
    if (!gate.ok)
      return gate.outcome
    try {
      const runtime = gate.runtime
      const state = await runtime.backend.readState(runtime.id)
      const backendKey = runtime.secure
        ? await protectName(gate.keyring!, key)
        : key
      const record = ownRecord(state.records, backendKey)
      if (!record)
        return { outcome: 'not-found', reason: 'never-written' }
      if (record.value === null)
        return { outcome: 'not-found', reason: 'deleted', revision: record.revision }
      const value = runtime.secure
        ? await openBytes(gate.keyring!, record.value)
        : record.value.slice()
      if (value === null)
        return { outcome: 'corrupt' }
      return {
        outcome: 'found',
        value: value.slice(),
        revision: record.revision,
      }
    }
    catch (error) {
      return readFailureFrom(error)
    }
    finally {
      gate.release()
    }
  }

  async list(): Promise<ListResult> {
    const gate = beginHandleOperation(this.state, 'read')
    if (!gate.ok)
      return gate.outcome
    try {
      const runtime = gate.runtime
      const state = await runtime.backend.readState(runtime.id)
      const entries = await decodeVisibleEntries(runtime, gate.keyring, state)
      if (!entries)
        return { outcome: 'corrupt' }
      return { outcome: 'ok', sequence: state.sequence, entries }
    }
    catch (error) {
      return readFailureFrom(error)
    }
    finally {
      gate.release()
    }
  }

  async snapshot(): Promise<SnapshotResult> {
    const gate = beginHandleOperation(this.state, 'read')
    if (!gate.ok)
      return gate.outcome
    try {
      const runtime = gate.runtime
      const state = await runtime.backend.readState(runtime.id)
      const entries = await decodeVisibleEntries(runtime, gate.keyring, state)
      if (!entries)
        return { outcome: 'corrupt' }
      return {
        outcome: 'ok',
        sequence: state.sequence,
        cursor: encodeCursor(runtime.id, runtime.epoch, state.sequence),
        entries,
      }
    }
    catch (error) {
      return readFailureFrom(error)
    }
    finally {
      gate.release()
    }
  }

  async commit(changeSet: ChangeSet): Promise<CommitResult> {
    const gate = beginHandleOperation(this.state, 'change')
    if (!gate.ok)
      return gate.outcome

    let submitted = false
    try {
      const runtime = gate.runtime
      const keyring = gate.keyring
      const normalized = normalizeChangeSet(changeSet)

      let limits: StorageLimits
      try {
        limits = await runtime.backend.limits(runtime.id)
      }
      catch (error) {
        return commitFailureFrom(error, false)
      }
      if (!limits.available)
        return { outcome: 'unavailable' }
      if (normalized.mutations.length === 0)
        return { outcome: 'no-change' }

      let changeSetBytes = 0
      for (const mutation of normalized.mutations) {
        if (mutation.kind !== 'put')
          continue
        const value = mutation.value!
        if (limits.maxRecordBytes !== null && value.byteLength > limits.maxRecordBytes)
          return { outcome: 'too-large' }
        changeSetBytes += value.byteLength
      }
      if (limits.maxChangeSetBytes !== null && changeSetBytes > limits.maxChangeSetBytes)
        return { outcome: 'too-large' }

      const backendKeyByKey = new Map<string, string>()
      const involvedKeys = new Set<string>()
      for (const mutation of normalized.mutations)
        involvedKeys.add(mutation.key)
      for (const condition of normalized.conditions)
        involvedKeys.add(condition.key)
      for (const originalKey of involvedKeys) {
        const backendKey = runtime.secure
          ? await protectName(keyring!, originalKey)
          : originalKey
        backendKeyByKey.set(originalKey, backendKey)
      }

      const conditions: BackendCondition[] = normalized.conditions.map((condition) => {
        const key = backendKeyByKey.get(condition.key)!
        if ('absent' in condition)
          return { key, kind: 'absent' }
        return { key, kind: 'revision', revision: condition.revision }
      })

      const mutations: BackendMutation[] = []
      for (const mutation of normalized.mutations) {
        const key = backendKeyByKey.get(mutation.key)!
        const revision = crypto.randomUUID()
        if (mutation.kind === 'put') {
          const value = runtime.secure
            ? await sealBytes(keyring!, mutation.value!)
            : mutation.value!.slice()
          mutations.push({
            key,
            kind: 'put',
            value,
            revision,
            recordEntry: await protectRecordEntry(keyring, { key: mutation.key, kind: 'put', revision }),
          })
        }
        else {
          mutations.push({
            key,
            kind: 'delete',
            revision,
            recordEntry: await protectRecordEntry(keyring, { key: mutation.key, kind: 'delete', revision }),
          })
        }
      }

      let result
      try {
        submitted = true
        result = await runtime.backend.commit(runtime.id, { conditions, mutations })
      }
      catch (error) {
        return commitFailureFrom(error, submitted)
      }

      if (result.outcome === 'committed') {
        const originalKeyByBackendKey = new Map<string, string>()
        for (const [originalKey, backendKey] of backendKeyByKey)
          originalKeyByBackendKey.set(backendKey, originalKey)
        const revisions: Record<string, string> = {}
        for (const [backendKey, revision] of Object.entries(result.revisions))
          revisions[originalKeyByBackendKey.get(backendKey) ?? backendKey] = revision
        notifyObservers(runtime)
        return { outcome: 'committed', sequence: result.sequence, revisions }
      }
      if (result.outcome === 'condition-failed')
        return { outcome: 'condition-failed' }
      return result
    }
    catch (error) {
      if (error instanceof StorageHostError)
        throw error
      return commitFailureFrom(error, submitted)
    }
    finally {
      gate.release()
    }
  }

  async clear(): Promise<CommitResult> {
    const gate = beginHandleOperation(this.state, 'change')
    if (!gate.ok)
      return gate.outcome

    let submitted = false
    try {
      const runtime = gate.runtime
      const keyring = gate.keyring

      let limits: StorageLimits
      try {
        limits = await runtime.backend.limits(runtime.id)
      }
      catch (error) {
        return commitFailureFrom(error, false)
      }
      if (!limits.available)
        return { outcome: 'unavailable' }

      const recordEntry = await protectRecordEntry(keyring, { kind: 'clear' })
      let result
      try {
        submitted = true
        result = await runtime.backend.clear(runtime.id, { recordEntry })
      }
      catch (error) {
        return commitFailureFrom(error, submitted)
      }

      if (result.outcome === 'committed') {
        let revisions = result.revisions
        if (runtime.secure) {
          const revealed: Record<string, string> = {}
          for (const [backendKey, revision] of Object.entries(result.revisions)) {
            const originalKey = await revealName(keyring!, backendKey)
            if (originalKey === null)
              return { outcome: 'corrupt' }
            revealed[originalKey] = revision
          }
          revisions = revealed
        }
        notifyObservers(runtime)
        return { outcome: 'committed', sequence: result.sequence, revisions }
      }
      return result
    }
    catch (error) {
      if (error instanceof StorageHostError)
        throw error
      return commitFailureFrom(error, submitted)
    }
    finally {
      gate.release()
    }
  }

  async readChanges(cursor: string, options?: ReadChangesOptions): Promise<ChangesResult> {
    const gate = beginHandleOperation(this.state, 'observe')
    if (!gate.ok)
      return gate.outcome
    try {
      const runtime = gate.runtime
      const parsed = decodeCursor(cursor)
      if (!parsed || parsed.namespaceId !== runtime.id || parsed.epoch !== runtime.epoch)
        return { outcome: 'history-unavailable' }

      const limit = options?.limit
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
        throw new StorageHostError('invalid-request', 'A history read limit must be a non-negative integer')

      let state: BackendState
      try {
        state = await runtime.backend.readState(runtime.id)
      }
      catch (error) {
        return readFailureFrom(error) as ChangesResult
      }

      if (parsed.sequence > state.sequence || parsed.sequence < state.historyFloor)
        return { outcome: 'history-unavailable' }

      const pending = [...state.history]
        .filter(entry => entry.sequence > parsed.sequence)
        .sort((left, right) => left.sequence - right.sequence)
      if (pending.length > 0 && pending[0].sequence !== parsed.sequence + 1)
        return { outcome: 'history-unavailable' }

      const selected = limit === undefined
        ? pending
        : pending.slice(0, limit)
      const records: ChangeRecord[] = []
      for (const entry of selected) {
        const record = await decodeHistoryEntry(runtime, gate.keyring, entry)
        if (!record)
          return { outcome: 'corrupt' }
        records.push(record)
      }

      const nextSequence = selected.length > 0
        ? selected[selected.length - 1].sequence
        : parsed.sequence
      return {
        outcome: 'ok',
        records,
        cursor: encodeCursor(runtime.id, runtime.epoch, nextSequence),
      }
    }
    catch (error) {
      if (error instanceof StorageHostError)
        throw error
      return readFailureFrom(error) as ChangesResult
    }
    finally {
      gate.release()
    }
  }

  async limits(): Promise<LimitsResult> {
    const gate = beginHandleOperation(this.state, null)
    if (!gate.ok)
      return gate.outcome
    try {
      const limits = await gate.runtime.backend.limits(gate.runtime.id)
      return { outcome: 'ok', limits }
    }
    catch {
      return { outcome: 'unavailable' }
    }
    finally {
      gate.release()
    }
  }

  subscribe(listener: StorageObserver): () => void {
    const state = this.state
    const runtime = state.runtime
    if (state.revoked || runtime.status === 'destroyed' || !state.uses.has('observe'))
      throw new StorageHostError('denied', 'The handle cannot observe this namespace')
    if (runtime.status === 'moving')
      throw new StorageHostError('unavailable', 'The namespace is moving')
    if (runtime.secure && !runtime.keyring)
      throw new StorageHostError('unavailable', 'The namespace key is unavailable')

    const entry: ObserverEntry = { handle: state, listener }
    runtime.observers.add(entry)
    return () => runtime.observers.delete(entry)
  }
}

function normalizeRetention(retention: number | null | undefined): number | null {
  if (retention === undefined || retention === null)
    return null
  if (!Number.isInteger(retention) || retention < 0)
    invalidRequest('History retention must be a non-negative integer or null')
  return retention
}

function mapHostError(error: unknown): StorageHostError {
  if (error instanceof StorageHostError)
    return error
  if (error instanceof StorageBackendError) {
    switch (error.code) {
      case 'namespace-missing':
        return new StorageHostError('namespace-not-found', error.message)
      case 'namespace-exists':
        return new StorageHostError('namespace-exists', error.message)
      case 'corrupt':
        return new StorageHostError('corrupt', error.message)
      case 'capacity-exceeded':
        return new StorageHostError('capacity-exceeded', error.message)
      case 'too-large':
        return new StorageHostError('too-large', error.message)
      default:
        return new StorageHostError('unavailable', error.message)
    }
  }
  return new StorageHostError('unavailable', errorMessageFrom(error) ?? (String(error)))
}

function moveFailureReason(error: unknown): Extract<MoveOutcome, { outcome: 'failed' }>['reason'] {
  if (error instanceof StorageBackendError) {
    if (error.code === 'corrupt')
      return 'corrupt'
    if (error.code === 'capacity-exceeded')
      return 'capacity-exceeded'
    if (error.code === 'too-large')
      return 'too-large'
  }
  return 'target-unavailable'
}

function assertKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.byteLength === 0)
    throw new StorageHostError('invalid-key', 'A secure namespace key must be a non-empty byte array')
}

class StorageHostImpl implements StorageHost {
  private readonly namespaces = new Map<string, NamespaceRuntime>()

  constructor(private readonly backends: Record<string, StorageBackend>) {}

  private requireNamespace(id: string): NamespaceRuntime {
    const runtime = this.namespaces.get(id)
    if (!runtime)
      throw new StorageHostError('namespace-not-found', `No namespace exists with id: ${id}`)
    return runtime
  }

  private requireBackend(name: string): StorageBackend {
    const backend = Object.hasOwn(this.backends, name)
      ? this.backends[name]
      : undefined
    if (!backend)
      throw new StorageHostError('backend-not-found', `No backend is registered with name: ${name}`)
    return backend
  }

  async createNamespace(options: CreateNamespaceOptions): Promise<{ id: string }> {
    const backend = this.requireBackend(options.backend)
    const id = options.id ?? crypto.randomUUID()
    if (typeof id !== 'string' || id.length === 0)
      throw new StorageHostError('invalid-request', 'A namespace id must be a non-empty string')
    if (this.namespaces.has(id))
      throw new StorageHostError('namespace-exists', `A namespace already exists with id: ${id}`)

    const retention = normalizeRetention(options.retention)
    const epoch = crypto.randomUUID()
    let keyring: SecureKeyring | undefined
    let key: Uint8Array | undefined

    if (options.secure !== undefined) {
      assertKey(options.secure.key)
      key = options.secure.key.slice()
      keyring = await deriveSecureKeyring(key)
    }

    let state = createEmptyBackendState(retention)
    if (keyring) {
      state = await secureStateFromPlain(state, keyring, epoch)
    }
    else {
      state.meta[META_EPOCH] = encodeUtf8(epoch)
    }

    try {
      await backend.createNamespace(id, state)
    }
    catch (error) {
      throw mapHostError(error)
    }

    this.namespaces.set(id, {
      id,
      backendName: options.backend,
      backend,
      epoch,
      retention,
      secure: keyring !== undefined,
      key,
      keyring,
      status: 'active',
      handles: new Set(),
      observers: new Set(),
      inFlight: 0,
      drainWaiters: new Set(),
    })
    return { id }
  }

  async openNamespace(options: OpenNamespaceOptions): Promise<{ id: string }> {
    const backend = this.requireBackend(options.backend)
    if (this.namespaces.has(options.id))
      throw new StorageHostError('namespace-exists', `A namespace is already open with id: ${options.id}`)

    let state: BackendState
    try {
      state = await backend.readState(options.id)
    }
    catch (error) {
      throw mapHostError(error)
    }
    const epoch = readEpoch(state)
    if (!epoch)
      throw new StorageHostError('corrupt', 'The namespace has no readable epoch')

    this.namespaces.set(options.id, {
      id: options.id,
      backendName: options.backend,
      backend,
      epoch,
      retention: state.retention,
      secure: isSecureState(state),
      key: undefined,
      keyring: undefined,
      status: 'active',
      handles: new Set(),
      observers: new Set(),
      inFlight: 0,
      drainWaiters: new Set(),
    })
    return { id: options.id }
  }

  issueHandle(namespaceId: string, uses: readonly StorageUse[]): StorageHandle {
    const runtime = this.requireNamespace(namespaceId)
    if (runtime.status === 'destroyed')
      throw new StorageHostError('namespace-not-found', 'The namespace is destroyed')
    if (!Array.isArray(uses))
      throw new StorageHostError('invalid-request', 'Uses must be an array')
    for (const use of uses) {
      if (use !== 'read' && use !== 'change' && use !== 'observe')
        throw new StorageHostError('invalid-request', `Unknown storage use: ${String(use)}`)
    }

    const state: HandleState = {
      runtime,
      uses: new Set(uses),
      revoked: false,
    }
    runtime.handles.add(state)
    return new StorageHandleImpl(state)
  }

  revokeHandle(handle: StorageHandle): void {
    if (!(handle instanceof StorageHandleImpl))
      return
    const state = handle.state
    state.revoked = true
    state.runtime.handles.delete(state)
    for (const observer of [...state.runtime.observers]) {
      if (observer.handle === state)
        state.runtime.observers.delete(observer)
    }
  }

  async unlock(namespaceId: string, key: Uint8Array): Promise<boolean> {
    const runtime = this.requireNamespace(namespaceId)
    if (!runtime.secure)
      throw new StorageHostError('namespace-not-secure', 'The namespace is not secure')
    if (runtime.status === 'moving')
      throw new StorageHostError('moving', 'The namespace is moving')
    if (!(key instanceof Uint8Array) || key.byteLength === 0)
      return false

    let keyring: SecureKeyring
    try {
      keyring = await deriveSecureKeyring(key)
    }
    catch {
      return false
    }

    let state: BackendState
    try {
      state = await runtime.backend.readState(runtime.id)
    }
    catch (error) {
      throw mapHostError(error)
    }

    if (!await verifySecureKey(state, keyring))
      return false
    runtime.keyring = keyring
    runtime.key = key.slice()
    return true
  }

  lock(namespaceId: string): void {
    const runtime = this.requireNamespace(namespaceId)
    runtime.keyring = undefined
    runtime.key = undefined
    runtime.observers.clear()
  }

  async changeKey(namespaceId: string, key: Uint8Array): Promise<void> {
    const runtime = this.requireNamespace(namespaceId)
    if (!runtime.secure)
      throw new StorageHostError('namespace-not-secure', 'The namespace is not secure')
    if (runtime.status === 'moving')
      throw new StorageHostError('moving', 'The namespace is moving')
    assertKey(key)
    if (!runtime.keyring)
      throw new StorageHostError('key-unavailable', 'The secure namespace key is unavailable')

    runtime.status = 'moving'
    try {
      await waitForDrain(runtime)

      let state: BackendState
      try {
        state = await runtime.backend.readState(runtime.id)
      }
      catch (error) {
        throw mapHostError(error)
      }
      if (!await verifySecureKey(state, runtime.keyring))
        throw new StorageHostError('corrupt', 'The secure namespace key check failed')

      let nextKeyring: SecureKeyring
      try {
        nextKeyring = await deriveSecureKeyring(key)
      }
      catch {
        throw new StorageHostError('invalid-key', 'A secure namespace key must be a non-empty byte array')
      }
      let nextState: BackendState
      try {
        nextState = await rekeySecureState(state, runtime.keyring, nextKeyring)
      }
      catch (error) {
        throw mapHostError(error)
      }
      try {
        await runtime.backend.writeState(runtime.id, nextState)
      }
      catch (error) {
        throw mapHostError(error)
      }
      runtime.keyring = nextKeyring
      runtime.key = key.slice()
    }
    finally {
      if (runtime.status === 'moving')
        runtime.status = 'active'
    }
  }

  async promoteNamespace(namespaceId: string, key: Uint8Array): Promise<{ id: string }> {
    const runtime = this.requireNamespace(namespaceId)
    if (runtime.secure)
      throw new StorageHostError('namespace-secure', 'The namespace is already secure')
    if (runtime.status === 'moving')
      throw new StorageHostError('moving', 'The namespace is moving')
    assertKey(key)

    runtime.status = 'moving'
    let newId: string | undefined
    let created = false
    try {
      await waitForDrain(runtime)

      let oldState: BackendState
      try {
        oldState = await runtime.backend.readState(runtime.id)
      }
      catch (error) {
        throw mapHostError(error)
      }

      const keyring = await deriveSecureKeyring(key)
      const epoch = crypto.randomUUID()
      const secureState = await secureStateFromPlain(oldState, keyring, epoch)
      newId = crypto.randomUUID()
      try {
        await runtime.backend.createNamespace(newId, secureState)
        created = true
      }
      catch (error) {
        throw mapHostError(error)
      }

      let copied: BackendState
      try {
        copied = await runtime.backend.readState(newId)
      }
      catch (error) {
        throw mapHostError(error)
      }
      if (!backendStatesEqual(secureState, copied))
        throw new StorageHostError('corrupt', 'The promoted secure state did not verify')

      const newRuntime: NamespaceRuntime = {
        id: newId,
        backendName: runtime.backendName,
        backend: runtime.backend,
        epoch,
        retention: secureState.retention,
        secure: true,
        key: key.slice(),
        keyring,
        status: 'active',
        handles: new Set(),
        observers: new Set(),
        inFlight: 0,
        drainWaiters: new Set(),
      }

      try {
        await runtime.backend.deleteNamespace(namespaceId)
      }
      catch (error) {
        throw mapHostError(error)
      }

      runtime.status = 'destroyed'
      for (const handle of runtime.handles)
        handle.revoked = true
      runtime.handles.clear()
      runtime.observers.clear()
      this.namespaces.delete(namespaceId)
      this.namespaces.set(newId, newRuntime)
      return { id: newId }
    }
    catch (error) {
      if (created && newId)
        await runtime.backend.deleteNamespace(newId).catch(() => {})
      throw error
    }
    finally {
      if (runtime.status === 'moving')
        runtime.status = 'active'
    }
  }

  async moveNamespace(namespaceId: string, backendName: string): Promise<MoveOutcome> {
    const runtime = this.namespaces.get(namespaceId)
    if (!runtime)
      return { outcome: 'failed', reason: 'namespace-not-found' }
    if (runtime.status === 'destroyed')
      return { outcome: 'failed', reason: 'namespace-destroyed' }
    if (runtime.status === 'moving')
      return { outcome: 'failed', reason: 'already-moving' }

    const target = Object.hasOwn(this.backends, backendName)
      ? this.backends[backendName]
      : undefined
    if (!target)
      return { outcome: 'failed', reason: 'target-unavailable' }

    const oldBackend = runtime.backend
    runtime.status = 'moving'
    let created = false

    try {
      await waitForDrain(runtime)

      let previous: BackendState
      try {
        previous = await oldBackend.readState(namespaceId)
      }
      catch (error) {
        return {
          outcome: 'failed',
          reason: moveFailureReason(error),
        }
      }

      let limits: StorageLimits
      try {
        limits = await target.limits(namespaceId)
      }
      catch {
        return { outcome: 'failed', reason: 'target-unavailable' }
      }
      if (!limits.available)
        return { outcome: 'failed', reason: 'target-unavailable' }

      const epoch = crypto.randomUUID()
      const moved = cloneBackendState(previous)
      moved.meta[META_EPOCH] = encodeUtf8(epoch)

      const limitIssue = validateBackendStateLimits(moved, limits)
      if (limitIssue)
        return { outcome: 'failed', reason: limitIssue }

      try {
        await target.createNamespace(namespaceId, moved)
        created = true
      }
      catch (error) {
        if (error instanceof StorageBackendError && error.code === 'namespace-exists')
          return { outcome: 'failed', reason: 'target-conflict' }
        return {
          outcome: 'failed',
          reason: moveFailureReason(error),
        }
      }

      let copied: BackendState
      try {
        copied = await target.readState(namespaceId)
      }
      catch (error) {
        if (created)
          await target.deleteNamespace(namespaceId).catch(() => {})
        created = false
        return {
          outcome: 'failed',
          reason: moveFailureReason(error),
        }
      }
      if (!backendStatesEqual(moved, copied)) {
        await target.deleteNamespace(namespaceId).catch(() => {})
        created = false
        return { outcome: 'failed', reason: 'verification-failed' }
      }

      runtime.backend = target
      runtime.backendName = backendName
      runtime.epoch = epoch
      runtime.retention = moved.retention
      runtime.status = 'active'
      await oldBackend.deleteNamespace(namespaceId).catch(() => {})
      return { outcome: 'moved' }
    }
    catch {
      if (created)
        await target.deleteNamespace(namespaceId).catch(() => {})
      return { outcome: 'failed', reason: 'target-unavailable' }
    }
    finally {
      if (runtime.status === 'moving')
        runtime.status = 'active'
    }
  }

  async destroyNamespace(namespaceId: string): Promise<void> {
    const runtime = this.requireNamespace(namespaceId)
    if (runtime.status === 'moving')
      throw new StorageHostError('moving', 'A moving namespace cannot be destroyed')

    runtime.status = 'destroyed'
    for (const handle of runtime.handles)
      handle.revoked = true
    runtime.handles.clear()
    runtime.observers.clear()
    await waitForDrain(runtime)

    try {
      await runtime.backend.deleteNamespace(namespaceId)
    }
    catch (error) {
      throw mapHostError(error)
    }
    finally {
      this.namespaces.delete(namespaceId)
    }
  }
}

export function createStorageHost(options: StorageHostOptions): StorageHost {
  return new StorageHostImpl(options.backends)
}
