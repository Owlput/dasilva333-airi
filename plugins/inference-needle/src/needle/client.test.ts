import { drainGenerate } from '@proj-airi/inference-sdk/engine-contract'
import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'
import { describe, expect, it, vi } from 'vitest'

import { createNeedleEngine, NEEDLE_ENGINE_MANIFEST } from './client'

/** Drain one probe the way a pacing loop does: the artifact, or `null` for a miss. */
async function probe(
  engine: ReturnType<typeof createNeedleEngine>,
  input: Parameters<ReturnType<typeof createNeedleEngine>['generate']>[0],
) {
  const result = await drainGenerate(engine.generate(input))
  return result.ok ? result.value : Symbol.for('failed')
}

describe('needleEngine (Needle 2 Subconscious Runtime)', () => {
  it('declares itself a generator with no catalog', () => {
    // The artifact is free-form language, not a member of a bounded set, so the
    // kind is `generate`; the worker bundles one asset and offers no choice, so
    // there is nothing to enumerate before activation.
    expect(NEEDLE_ENGINE_MANIFEST.kind).toBe('generate')
    expect(NEEDLE_ENGINE_MANIFEST.catalog).toBeUndefined()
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
    const result = await drainGenerate(engine.generate({ probe: 'reaction', text: 'hello' }, { signal: controller.signal }))

    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error.code).toBe('CANCELLED')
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
    const dead = new DeadWorker()
    vi.stubGlobal('Worker', DeadWorker)
    configureInferenceRuntime({ createWorker: () => dead as unknown as Worker })

    try {
      const engine = createNeedleEngine()
      const activation = engine.activate()
      dead.fail('the worker script could not be loaded')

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
      configureInferenceRuntime({ createWorker: undefined })
    }
  })
})

/**
 * The smallest thing a client can be handed that behaves like a worker that never
 * loads: `addEventListener`, `postMessage`, `terminate`, and an `error` it can be
 * made to emit.
 */
class DeadWorker {
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type))
      this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  postMessage(): void {}

  terminate(): void {}

  fail(message: string): void {
    for (const listener of this.listeners.get('error') ?? [])
      listener({ message })
  }
}
