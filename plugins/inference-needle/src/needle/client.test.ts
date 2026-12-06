import { settle } from '@proj-airi/inference-sdk/engine-contract'
import { describe, expect, it, vi } from 'vitest'

import { createNeedleEngine, NEEDLE_ENGINE_MANIFEST } from './client'

/** Drain one probe the way a pacing loop does: the artifact, or `null` for a miss. */
async function probe(
  engine: ReturnType<typeof createNeedleEngine>,
  input: Parameters<ReturnType<typeof createNeedleEngine>['invoke']>[0],
) {
  // An abstention crosses the erased boundary as the empty string, so the pacing
  // loop's `|| null` is what makes a miss readable as one.
  return (await settle(engine.invoke(input))) || null
}

describe('needleEngine (Needle 2 Subconscious Runtime)', () => {
  it('declares itself a generator that publishes exactly one model', () => {
    // The artifact is free-form language, not a member of a bounded set, so the
    // kind is `generate`. The worker bundles one asset, so it names that asset:
    // every manifest publishes a catalog, and `needle-2` is the id the host's
    // model store answers for.
    expect(NEEDLE_ENGINE_MANIFEST.kind).toBe('generate')
    expect(NEEDLE_ENGINE_MANIFEST.catalog.models).toEqual([
      { id: 'needle-2', label: 'Needle 2 (bundled asset)' },
    ])
  })

  it('activates, reporting whether the WASM path or the fallback answered', async () => {
    const engine = createNeedleEngine()
    const progressSpy = vi.fn()

    const activated = await engine.activate({ onProgress: progressSpy })

    // Node has no Worker, so activation takes the degraded path — and that is
    // still success: pacing must not stall on a missing asset.
    expect(activated.ok).toBe(true)
    expect(activated.ok && activated.value.details).toMatchObject({ wasm: true })
    expect(progressSpy).toHaveBeenCalledWith({ phase: 'download', percent: 100 })
    expect(engine.state).toBe('ready')
  })

  it('probes the initial reaction (Task 2) on a user prompt', async () => {
    const engine = createNeedleEngine()

    // Not prepared yet: the probe abstains rather than starting a download inside
    // an active turn.
    expect(await probe(engine, { probe: 'reaction', text: 'Can you solve this algorithm challenge for me?' })).toBeNull()

    await engine.activate()

    // Prepared, but there is no Worker under Node: the probe abstains instead of
    // inventing a filler the engine cannot actually produce.
    expect(await probe(engine, { probe: 'reaction', text: 'Can you solve this algorithm challenge for me?' })).toBeNull()
    // An empty prompt is a miss, not an error.
    expect(await probe(engine, { probe: 'reaction', text: '   ' })).toBeNull()
  })

  it('probes the CoT pivot (Task 3) on a reasoning snippet', async () => {
    const engine = createNeedleEngine()
    await engine.activate()

    // The worker lives in a browser; here the probe answers null rather than
    // throwing, which is the same thing the caller does on a budget miss.
    expect(await probe(engine, { probe: 'pivot', text: 'We started with method A. Wait, that creates an edge case.' })).toBeNull()
    // Too short to hold a pivot: answered without asking the worker.
    expect(await probe(engine, { probe: 'pivot', text: 'Calculating...' })).toBeNull()
  })

  it('refuses an aborted probe as cancelled, not as a miss', async () => {
    const engine = createNeedleEngine()
    await engine.activate()

    const controller = new AbortController()
    controller.abort()

    // The abort is a rejection, not a miss: `CANCELLED` is what the pacing loop
    // must see instead of an empty filler.
    await expect(settle(engine.invoke({ probe: 'reaction', text: 'hello' }, { signal: controller.signal })))
      .rejects
      .toMatchObject({ code: 'CANCELLED' })
  })

  it('reports cache state without loading the asset', async () => {
    const engine = createNeedleEngine()

    // CacheStorage is absent under Node, so the probe answers false instead of
    // throwing — the same contract the settings page relies on.
    expect(await engine.isCached()).toBe(false)
  })

  it('handles terminate cleanly', () => {
    const engine = createNeedleEngine()
    expect(() => engine.terminate()).not.toThrow()
    expect(engine.state).toBe('terminated')
  })

  it('falls back to the rule engine when the worker dies before answering', async () => {
    // A worker whose script fails to load reports only `error`; it never answers.
    // Without a listener the handle stayed set, so every later prepare waited out
    // its full 60 s timeout and the engine never respawned.
    vi.stubGlobal('Worker', DeadWorker)

    try {
      const engine = createNeedleEngine()
      const activation = engine.activate()

      const outcome = await Promise.race([
        activation,
        new Promise(resolve => setTimeout(() => resolve('timeout'), 1000)),
      ])

      // The point of the test: it settles now, not after the download timeout.
      expect(outcome).not.toBe('timeout')
      expect(outcome).toMatchObject({ ok: true, value: { details: { wasm: false } } })
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})

/**
 * The smallest thing a client can be handed that behaves like a worker that never
 * loads: `addEventListener`, `postMessage`, `terminate`, and an `error` it emits
 * as soon as anyone subscribes to one — the moment a real script that 404s fails.
 */
class DeadWorker {
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type))
      this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
    // Deferred, so the client has finished wiring its handlers before the event
    // arrives — the same ordering a real `error` has.
    if (type === 'error')
      queueMicrotask(() => listener({ message: 'the worker script could not be loaded' }))
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  postMessage(): void {}

  terminate(): void {}
}
