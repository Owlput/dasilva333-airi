/**
 * The one wire between a window's platform cursor and its pointer hub (P3-D31).
 *
 * What can go wrong here is timing, not arithmetic: the adapter resolves after the bootstrap, so a feed that captured
 * it once would report nothing for the life of the window, and a feed that ran before it resolved would throw on
 * `undefined`. Both are asserted below, and so is the dispose half — a window that goes away must stop feeding.
 */
import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

import type { ModelDriverHost } from './host'

import { describe, expect, it } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'

import { usePlatformCursor } from './platform-cursor'

/** A hub that records what it was told, which is the only thing this composable touches. */
function recordingHub(): { host: ModelDriverHost, adapter: ModelDriverAdapter, calls: Array<{ x: number, y: number } | undefined> } {
  const calls: Array<{ x: number, y: number } | undefined> = []
  const adapter = {
    pointer: {
      setPlatformCursor: (point?: { x: number, y: number }) => calls.push(point),
    },
  } as ModelDriverAdapter
  return {
    host: {
      adapter: shallowRef<ModelDriverAdapter>(),
      prompts: shallowRef(),
    },
    adapter,
    calls,
  }
}

describe('feeding the platform cursor', () => {
  it('waits for the adapter instead of capturing it, then reports the current point', async () => {
    const { host, adapter, calls } = recordingHub()
    const x = shallowRef(10)
    const y = shallowRef(20)
    const scope = effectScope()
    scope.run(() => usePlatformCursor(host, () => ({ x: x.value, y: y.value })))

    await nextTick()
    expect(calls).toEqual([])

    host.adapter.value = adapter
    await nextTick()

    expect(calls).toEqual([
      { x: 10, y: 20 },
    ])
    scope.stop()
  })

  it('reports again only when the platform position changes', async () => {
    const { host, adapter, calls } = recordingHub()
    const x = shallowRef(10)
    const y = shallowRef(20)
    host.adapter.value = adapter

    const scope = effectScope()
    scope.run(() => usePlatformCursor(host, () => ({ x: x.value, y: y.value })))
    await nextTick()
    expect(calls).toHaveLength(1)

    x.value = 11
    await nextTick()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ x: 11, y: 20 })

    // A resting cursor produces no work: the composable reads refs, and Vue does not re-run an effect for an equal
    // value, which is what keeps a 60 Hz platform poll from becoming 60 Hz of pointer dispatch.
    await nextTick()
    expect(calls).toHaveLength(2)
    scope.stop()
  })

  it('forgets the position when the window goes away, and dispatches nothing for it', async () => {
    const { host, adapter, calls } = recordingHub()
    host.adapter.value = adapter

    const scope = effectScope()
    scope.run(() => usePlatformCursor(host, () => ({ x: 1, y: 2 })))
    await nextTick()
    expect(calls).toEqual([
      { x: 1, y: 2 },
    ])

    scope.stop()
    expect(calls).toEqual([
      { x: 1, y: 2 },
      undefined,
    ])
  })

  it('does nothing in a window that cannot host a driver', () => {
    // Web and Pocket provide no host at all (P3-D26); the composable must be a no-op rather than a throw.
    expect(() => usePlatformCursor(undefined, () => ({ x: 0, y: 0 }))).not.toThrow()
  })
})
