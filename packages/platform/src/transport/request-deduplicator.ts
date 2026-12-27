import type { PlatformWireHandler, PlatformWireReply, PlatformWireRequest } from '../transport'

import { errorMessageFrom } from '@moeru/std'

const DEFAULT_DEDUPE_RETENTION_MS = 5 * 60_000
const DEFAULT_DEDUPE_MAX_ENTRIES = 4_096

export interface PlatformRequestDeduplicatorOptions {
  readonly dedupeRetentionMs?: number
  readonly dedupeMaxEntries?: number
  readonly now?: () => number
}

export interface PlatformRequestDeduplicator {
  /**
   * Execute a new request once, or return the in-flight promise/cached reply for
   * a duplicate. Create one deduplicator per authenticated platform instance:
   * its lifetime is the authenticated room boundary (the room is not in the
   * server-delivered frames), and the key is sender instance id + message id.
   */
  execute: (
    handler: PlatformWireHandler,
    fromInstanceId: string,
    messageId: string,
    request: PlatformWireRequest,
  ) => Promise<PlatformWireReply>
  clear: () => void
}

interface DedupeEntry {
  state: 'running' | 'done'
  promise: Promise<PlatformWireReply>
  reply?: PlatformWireReply
  expiresAt?: number
}

function failure(outcome: 'unknown', reason: string): PlatformWireReply {
  return { outcome, reason }
}

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? String(error)
}

function positiveFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new RangeError(`${name} must be a positive finite number.`)
  return value
}

export function createPlatformRequestDeduplicator(
  options: PlatformRequestDeduplicatorOptions = {},
): PlatformRequestDeduplicator {
  const retentionMs = positiveFinite(options.dedupeRetentionMs ?? DEFAULT_DEDUPE_RETENTION_MS, 'dedupeRetentionMs')
  const maxEntries = positiveFinite(options.dedupeMaxEntries ?? DEFAULT_DEDUPE_MAX_ENTRIES, 'dedupeMaxEntries')
  const now = options.now ?? Date.now
  const cache = new Map<string, DedupeEntry>()

  function trim(): void {
    if (cache.size <= maxEntries)
      return
    for (const [key, entry] of cache) {
      if (cache.size <= maxEntries)
        break
      if (entry.state === 'done')
        cache.delete(key)
    }
  }

  function execute(
    handler: PlatformWireHandler,
    fromInstanceId: string,
    messageId: string,
    request: PlatformWireRequest,
  ): Promise<PlatformWireReply> {
    const key = `${fromInstanceId}\0${messageId}`
    const existing = cache.get(key)
    if (existing) {
      if (existing.state === 'running')
        return existing.promise
      if (existing.reply && existing.expiresAt && existing.expiresAt > now())
        return Promise.resolve(existing.reply)
      return Promise.resolve(failure('unknown', 'This message id has expired; the request was not executed again.'))
    }

    const entry: DedupeEntry = {
      state: 'running',
      promise: Promise.resolve(failure('unknown', 'The platform request did not settle.')),
    }
    entry.promise = (async () => {
      try {
        return await handler(fromInstanceId, request)
      }
      catch (error) {
        return failure('unknown', errorMessage(error))
      }
    })()
    cache.set(key, entry)
    void entry.promise.then((reply) => {
      entry.state = 'done'
      entry.reply = reply
      entry.expiresAt = now() + retentionMs
      trim()
    })
    return entry.promise
  }

  return {
    execute,
    clear() {
      cache.clear()
    },
  }
}
