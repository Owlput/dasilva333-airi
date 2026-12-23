import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { describe, expect, it, vi } from 'vitest'

import { createNeedleProvider, NEEDLE_PROVIDER_MANIFEST } from './client'

/** Drain one probe the way a pacing loop does: the artifact, or `null` for a miss. */
async function probe(
  provider: ReturnType<typeof createNeedleProvider>,
  input: Parameters<ReturnType<typeof createNeedleProvider>['invoke']>[0],
) {
  // An abstention crosses the erased boundary as the empty string, so the pacing
  // loop's `|| null` is what makes a miss readable as one.
  return (await settle(provider.invoke(input, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))) || null
}

describe('needleProvider (Needle 2 Subconscious Runtime)', () => {
  it('declares itself a generator', () => {
    // The artifact is free-form language, not a member of a bounded set, so the
    // kind is `generate`. The worker bundles one asset, and what the provider can
    // offer is answered by `catalog()` on demand rather than frozen into the
    // manifest.
    expect(NEEDLE_PROVIDER_MANIFEST.kind).toBe('generate')
    expect(NEEDLE_PROVIDER_MANIFEST.writes).toBe('text')
  })

  it('activates, reporting whether the WASM path or the fallback answered', async () => {
    const provider = createNeedleProvider()
    const progressSpy = vi.fn()

    const activated = await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, onProgress: progressSpy })

    // Node has no Worker, so activation takes the degraded path — and that is
    // still success: pacing must not stall on a missing asset.
    expect(activated.ok).toBe(true)
    expect(activated.ok && activated.value.details).toMatchObject({ wasm: true })
    expect(progressSpy).toHaveBeenCalledWith({ phase: 'download', percent: 100 })
    expect(provider.state).toBe('ready')
  })

  it('probes the initial reaction (Task 2) on a user prompt', async () => {
    const provider = createNeedleProvider()

    // Not prepared yet: the probe abstains rather than starting a download inside
    // an active turn.
    expect(await probe(provider, { probe: 'reaction', text: 'Can you solve this algorithm challenge for me?' })).toBeNull()

    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })

    // Prepared, but there is no Worker under Node: the probe abstains instead of
    // inventing a filler the provider cannot actually produce.
    expect(await probe(provider, { probe: 'reaction', text: 'Can you solve this algorithm challenge for me?' })).toBeNull()
    // An empty prompt is a miss, not an error.
    expect(await probe(provider, { probe: 'reaction', text: '   ' })).toBeNull()
  })

  it('probes the CoT pivot (Task 3) on a reasoning snippet', async () => {
    const provider = createNeedleProvider()
    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })

    // The worker lives in a browser; here the probe answers null rather than
    // throwing, which is the same thing the caller does on a budget miss.
    expect(await probe(provider, { probe: 'pivot', text: 'We started with method A. Wait, that creates an edge case.' })).toBeNull()
    // Too short to hold a pivot: answered without asking the worker.
    expect(await probe(provider, { probe: 'pivot', text: 'Calculating...' })).toBeNull()
  })

  it('refuses an aborted probe as cancelled, not as a miss', async () => {
    const provider = createNeedleProvider()
    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })

    const controller = new AbortController()
    controller.abort()

    // The abort is a rejection, not a miss: `CANCELLED` is what the pacing loop
    // must see instead of an empty filler.
    await expect(settle(provider.invoke({ probe: 'reaction', text: 'hello' }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: controller.signal })))
      .rejects
      .toMatchObject({ code: 'CANCELLED' })
  })

  it('reports cache state without loading the asset', async () => {
    const provider = createNeedleProvider()

    // CacheStorage is absent under Node, so the probe answers false instead of
    // throwing — the same contract the settings page relies on.
    expect(await provider.isCached()).toBe(false)
  })

  it('handles terminate cleanly', () => {
    const provider = createNeedleProvider()
    expect(() => provider.terminate()).not.toThrow()
    expect(provider.state).toBe('terminated')
  })

  it('falls back to the rule provider when the worker dies before answering', async () => {
    // A worker whose script fails to load reports only `error`; it never answers.
    // Without a listener the handle stayed set, so every later prepare waited out
    // its full 60 s timeout and the provider never respawned.
    vi.stubGlobal('Worker', DeadWorker)

    try {
      const provider = createNeedleProvider()
      const activation = provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })

      const outcome = await Promise.race([
        activation,
        new Promise(resolve => setTimeout(resolve, 1000, 'timeout')),
      ])

      // The point of the test: it settles now, not after the download timeout.
      expect(outcome).not.toBe('timeout')
      expect(outcome).toMatchObject({
        ok: true,
        value: {
          details: { wasm: false },
        },
      })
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
