import type {
  BackendClearRequest,
  BackendCommitRequest,
  BackendState,
  StorageBackend,
  StorageLimits,
} from '@proj-airi/storage-sdk'

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { access, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import {
  applyBackendClear,
  applyBackendCommit,
  cloneBackendState,
  StorageBackendError,
  validateBackendStateLimits,
} from '@proj-airi/storage-sdk'
import { lock as acquireLock } from 'proper-lockfile'

import { decodeBackendState, encodeBackendState } from './codec'

export interface FilesystemBackendOptions {
  directory: string
  maxRecordBytes?: number | null
  maxChangeSetBytes?: number | null
  capacityBytes?: number | null
  available?: boolean
  lockTimeoutMs?: number
  lockStaleMs?: number
}

function toBackendError(error: unknown): StorageBackendError {
  if (error instanceof StorageBackendError)
    return error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return new StorageBackendError('capacity-exceeded', 'The filesystem has no space for the namespace')
  return new StorageBackendError('unavailable', errorMessageFrom(error) ?? (String(error)))
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolvePromise => setTimeout(resolvePromise, milliseconds))
}

export function createFilesystemBackend(options: FilesystemBackendOptions): StorageBackend {
  const directory = resolve(options.directory)
  const lockTimeoutMs = options.lockTimeoutMs ?? 5000
  const lockStaleMs = Math.max(options.lockStaleMs ?? 60_000, 5000)
  const limits: StorageLimits = {
    maxRecordBytes: options.maxRecordBytes ?? null,
    maxChangeSetBytes: options.maxChangeSetBytes ?? null,
    capacityBytes: options.capacityBytes ?? null,
    available: options.available ?? true,
  }

  function namespacePath(namespaceId: string): string {
    return join(directory, `${Buffer.from(namespaceId, 'utf8').toString('base64url')}.json`)
  }

  function assertAvailable(): void {
    if (!limits.available)
      throw new StorageBackendError('unavailable', 'The filesystem backend is unavailable')
  }

  function assertStateFits(state: BackendState): void {
    const issue = validateBackendStateLimits(state, limits)
    if (issue)
      throw new StorageBackendError(issue, `The state does not fit the filesystem backend limits: ${issue}`)
  }

  async function exists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return false
      throw toBackendError(error)
    }
  }

  async function readFileState(path: string): Promise<BackendState> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new StorageBackendError('namespace-missing', 'The namespace file does not exist')
      throw toBackendError(error)
    }
    return decodeBackendState(text)
  }

  async function writeFileState(path: string, state: BackendState): Promise<void> {
    const text = encodeBackendState(state)
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      const handle = await open(temporary, 'w')
      try {
        await handle.writeFile(text, 'utf8')
        await handle.sync()
      }
      finally {
        await handle.close()
      }
      await rename(temporary, path)
    }
    catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      throw toBackendError(error)
    }
  }

  async function withNamespaceLock<T>(namespaceId: string, work: () => Promise<T>): Promise<T> {
    await mkdir(directory, { recursive: true })
    const path = namespacePath(namespaceId)
    const startedAt = Date.now()
    let release: (() => Promise<void>) | undefined
    let compromised: Error | undefined
    while (!release) {
      compromised = undefined
      try {
        release = await acquireLock(path, {
          realpath: false,
          stale: lockStaleMs,
          update: Math.min(lockStaleMs / 2, 5000),
          retries: 0,
          onCompromised: (error) => {
            compromised = error
          },
        })
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ELOCKED')
          throw toBackendError(error)
        if (Date.now() - startedAt >= lockTimeoutMs)
          throw new StorageBackendError('unavailable', 'Timed out waiting for the namespace file lock')
        await delay(Math.min(25, Math.max(1, lockTimeoutMs - (Date.now() - startedAt))))
      }
    }

    let result!: T
    let workError: unknown
    try {
      result = await work()
    }
    catch (error) {
      workError = error
    }
    let releaseError: unknown
    try {
      await release()
    }
    catch (error) {
      releaseError = error
    }
    if (workError)
      throw workError
    if (compromised)
      throw new StorageBackendError('unavailable', `The namespace file lock was compromised: ${compromised.message}`)
    if (releaseError)
      throw toBackendError(releaseError)
    return result
  }

  return {
    async limits() {
      return { ...limits }
    },

    async createNamespace(namespaceId, state) {
      assertAvailable()
      const stored = cloneBackendState(state)
      assertStateFits(stored)
      await withNamespaceLock(namespaceId, async () => {
        const path = namespacePath(namespaceId)
        if (await exists(path))
          throw new StorageBackendError('namespace-exists', `A namespace already exists with id: ${namespaceId}`)
        await writeFileState(path, stored)
      })
    },

    async readState(namespaceId) {
      assertAvailable()
      return readFileState(namespacePath(namespaceId))
    },

    async writeState(namespaceId, state) {
      assertAvailable()
      const stored = cloneBackendState(state)
      assertStateFits(stored)
      await withNamespaceLock(namespaceId, async () => {
        const path = namespacePath(namespaceId)
        if (!await exists(path))
          throw new StorageBackendError('namespace-missing', 'The namespace file does not exist')
        await writeFileState(path, stored)
      })
    },

    async deleteNamespace(namespaceId) {
      await withNamespaceLock(namespaceId, async () => {
        await rm(namespacePath(namespaceId), { force: true })
      })
    },

    async commit(namespaceId: string, request: BackendCommitRequest) {
      if (!limits.available)
        return { outcome: 'unavailable' }
      return withNamespaceLock(namespaceId, async () => {
        const path = namespacePath(namespaceId)
        const state = await readFileState(path)
        const application = applyBackendCommit(state, request, limits)
        if (application.result.outcome === 'committed')
          await writeFileState(path, application.state)
        return application.result
      })
    },

    async clear(namespaceId: string, request: BackendClearRequest) {
      if (!limits.available)
        return { outcome: 'unavailable' }
      return withNamespaceLock(namespaceId, async () => {
        const path = namespacePath(namespaceId)
        const state = await readFileState(path)
        const application = applyBackendClear(state, request, limits)
        if (application.result.outcome === 'committed')
          await writeFileState(path, application.state)
        return application.result
      })
    },
  }
}

export { decodeBackendState, encodeBackendState } from './codec'
export type { BackendState }
