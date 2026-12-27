import { describe, expect, it } from 'vitest'

import { createPlatformRequestDeduplicator } from './request-deduplicator'

const request = { type: 'enumerate' } as const
const reply = { outcome: 'membershipLeft' } as const

describe('platform request deduplicator', () => {
  it('coalesces in-flight duplicates and returns the cached reply afterwards', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const deduplicator = createPlatformRequestDeduplicator()
    const handler = async () => {
      calls += 1
      await gate
      return reply
    }

    const first = deduplicator.execute(handler, 'peer-a', 'message-1', request)
    const duplicate = deduplicator.execute(handler, 'peer-a', 'message-1', request)
    expect(calls).toBe(1)
    expect(duplicate).toBe(first)
    release()
    await expect(first).resolves.toEqual(reply)
    await expect(deduplicator.execute(handler, 'peer-a', 'message-1', request)).resolves.toEqual(reply)
    expect(calls).toBe(1)
  })

  it('keys the cache by sender instance id as well as message id', async () => {
    let calls = 0
    const deduplicator = createPlatformRequestDeduplicator()
    const handler = async () => {
      calls += 1
      return reply
    }
    await deduplicator.execute(handler, 'peer-a', 'message-1', request)
    await deduplicator.execute(handler, 'peer-b', 'message-1', request)
    expect(calls).toBe(2)
  })

  it('returns an unknown failure for an expired duplicate instead of running it again', async () => {
    let clock = 0
    let calls = 0
    const deduplicator = createPlatformRequestDeduplicator({
      dedupeRetentionMs: 100,
      now: () => clock,
    })
    const handler = async () => {
      calls += 1
      return reply
    }
    await deduplicator.execute(handler, 'peer-a', 'message-1', request)
    clock = 101
    await expect(deduplicator.execute(handler, 'peer-a', 'message-1', request)).resolves.toMatchObject({
      outcome: 'unknown',
      reason: expect.stringContaining('expired'),
    })
    expect(calls).toBe(1)
  })

  it('evicts completed entries once the configured cache bound is exceeded', async () => {
    let calls = 0
    const deduplicator = createPlatformRequestDeduplicator({ dedupeMaxEntries: 2 })
    const handler = async () => {
      calls += 1
      return reply
    }
    for (const id of ['message-1', 'message-2', 'message-3'])
      await deduplicator.execute(handler, 'peer-a', id, request)
    expect(calls).toBe(3)
    await deduplicator.execute(handler, 'peer-a', 'message-1', request)
    expect(calls).toBe(4)
  })
})
