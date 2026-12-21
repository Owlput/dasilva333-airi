import type { BackendState, StorageBackend } from '../backend'
import type { StorageLimits } from '../types'

import {
  StorageBackendError,
  applyBackendClear,
  applyBackendCommit,
  cloneBackendState,
  validateBackendStateLimits,
} from '../backend'

export interface MemoryBackendOptions {
  maxRecordBytes?: number | null
  maxChangeSetBytes?: number | null
  capacityBytes?: number | null
  available?: boolean
}

/**
 * A non-durable reference backend for contract tests and local prototypes.
 * Durable adapters live in their own packages.
 */
export interface MemoryStorageBackend extends StorageBackend {
  stateOf: (namespaceId: string) => BackendState | undefined
  replaceState: (namespaceId: string, state: BackendState) => void
  setLimits: (limits: MemoryBackendOptions) => void
}

export function createMemoryBackend(options: MemoryBackendOptions = {}): MemoryStorageBackend {
  const states = new Map<string, BackendState>()
  let limits: StorageLimits = {
    maxRecordBytes: options.maxRecordBytes ?? null,
    maxChangeSetBytes: options.maxChangeSetBytes ?? null,
    capacityBytes: options.capacityBytes ?? null,
    available: options.available ?? true,
  }

  function requireState(namespaceId: string): BackendState {
    const state = states.get(namespaceId)
    if (!state)
      throw new StorageBackendError('namespace-missing', `No namespace exists with id: ${namespaceId}`)
    return state
  }

  function assertAvailable(): void {
    if (!limits.available)
      throw new StorageBackendError('unavailable', 'The memory backend is unavailable')
  }

  function assertStateFits(state: BackendState): void {
    const issue = validateBackendStateLimits(state, limits)
    if (issue)
      throw new StorageBackendError(issue, `The state does not fit backend limits: ${issue}`)
  }

  return {
    async limits() {
      return { ...limits }
    },

    async createNamespace(namespaceId, state) {
      assertAvailable()
      if (states.has(namespaceId))
        throw new StorageBackendError('namespace-exists', `A namespace already exists with id: ${namespaceId}`)
      assertStateFits(state)
      states.set(namespaceId, cloneBackendState(state))
    },

    async readState(namespaceId) {
      assertAvailable()
      return cloneBackendState(requireState(namespaceId))
    },

    async writeState(namespaceId, state) {
      assertAvailable()
      requireState(namespaceId)
      assertStateFits(state)
      states.set(namespaceId, cloneBackendState(state))
    },

    async deleteNamespace(namespaceId) {
      states.delete(namespaceId)
    },

    async commit(namespaceId, request) {
      const state = requireState(namespaceId)
      const application = applyBackendCommit(state, request, limits)
      if (application.result.outcome === 'committed')
        states.set(namespaceId, cloneBackendState(application.state))
      return application.result
    },

    async clear(namespaceId, request) {
      const state = requireState(namespaceId)
      const application = applyBackendClear(state, request, limits)
      if (application.result.outcome === 'committed')
        states.set(namespaceId, cloneBackendState(application.state))
      return application.result
    },

    stateOf(namespaceId) {
      const state = states.get(namespaceId)
      return state
        ? cloneBackendState(state)
        : undefined
    },

    replaceState(namespaceId, state) {
      states.set(namespaceId, cloneBackendState(state))
    },

    setLimits(next) {
      limits = {
        maxRecordBytes: next.maxRecordBytes === undefined
          ? limits.maxRecordBytes
          : next.maxRecordBytes,
        maxChangeSetBytes: next.maxChangeSetBytes === undefined
          ? limits.maxChangeSetBytes
          : next.maxChangeSetBytes,
        capacityBytes: next.capacityBytes === undefined
          ? limits.capacityBytes
          : next.capacityBytes,
        available: next.available === undefined
          ? limits.available
          : next.available,
      }
    },
  }
}
