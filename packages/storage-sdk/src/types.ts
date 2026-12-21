export type StorageUse = 'read' | 'change' | 'observe'

/** Values are opaque bytes. The SDK never interprets their contents. */
export type StorageValue = Uint8Array

export interface StorageLimits {
  maxRecordBytes: number | null
  maxChangeSetBytes: number | null
  capacityBytes: number | null
  available: boolean
}

export interface DeniedOutcome {
  outcome: 'denied'
}

export interface UnavailableOutcome {
  outcome: 'unavailable'
}

export interface CorruptOutcome {
  outcome: 'corrupt'
}

export type StorageFailure = DeniedOutcome | UnavailableOutcome | CorruptOutcome

export type ReadResult
  = | { outcome: 'found', value: StorageValue, revision: string }
    | { outcome: 'not-found', reason: 'never-written' }
    | { outcome: 'not-found', reason: 'deleted', revision: string }
    | StorageFailure

export interface StorageEntry {
  key: string
  value: StorageValue
  revision: string
}

export type ListResult
  = | { outcome: 'ok', sequence: number, entries: StorageEntry[] }
    | StorageFailure

export interface StorageSnapshot {
  sequence: number
  cursor: string
  entries: StorageEntry[]
}

export type SnapshotResult
  = | ({ outcome: 'ok' } & StorageSnapshot)
    | StorageFailure

export type StorageCondition
  = | { key: string, absent: true }
    | { key: string, revision: string }

export interface ChangeSet {
  conditions?: StorageCondition[]
  puts?: Array<{ key: string, value: StorageValue }>
  deletes?: string[]
}

export interface ChangeEntry {
  key: string
  kind: 'put' | 'delete'
  revision: string
}

export type ChangeRecord
  = | { sequence: number, kind: 'change', entries: ChangeEntry[] }
    | { sequence: number, kind: 'clear' }

export type CommitResult
  = | { outcome: 'committed', sequence: number, revisions: Record<string, string> }
    | { outcome: 'no-change' }
    | { outcome: 'condition-failed', key?: string }
    | { outcome: 'too-large' }
    | { outcome: 'capacity-exceeded' }
    | DeniedOutcome
    | UnavailableOutcome
    | CorruptOutcome
    | { outcome: 'unknown' }

export type ChangesResult
  = | { outcome: 'ok', records: ChangeRecord[], cursor: string }
    | { outcome: 'history-unavailable' }
    | DeniedOutcome
    | UnavailableOutcome
    | CorruptOutcome

export type LimitsResult
  = | { outcome: 'ok', limits: StorageLimits }
    | DeniedOutcome
    | UnavailableOutcome

export type MoveOutcome
  = | { outcome: 'moved' }
    | {
      outcome: 'failed'
      reason:
        | 'namespace-not-found'
        | 'namespace-destroyed'
        | 'already-moving'
        | 'target-unavailable'
        | 'target-conflict'
        | 'capacity-exceeded'
        | 'too-large'
        | 'corrupt'
        | 'verification-failed'
    }

export type StorageObserver = () => void

export interface ReadChangesOptions {
  limit?: number
}

export interface StorageHandle {
  read: (key: string) => Promise<ReadResult>
  list: () => Promise<ListResult>
  snapshot: () => Promise<SnapshotResult>
  commit: (changeSet: ChangeSet) => Promise<CommitResult>
  clear: () => Promise<CommitResult>
  readChanges: (cursor: string, options?: ReadChangesOptions) => Promise<ChangesResult>
  limits: () => Promise<LimitsResult>
  /**
   * Notification only says that history may contain work. Reading history still requires the
   * observe use and a valid cursor. Throws a StorageHostError when the handle cannot observe.
   */
  subscribe: (listener: StorageObserver) => () => void
}
