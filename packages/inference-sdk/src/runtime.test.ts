/**
 * The injection surface, exercised through a fresh module per case.
 *
 * `configureInferenceRuntime` merges into module-level state, so a static import
 * would let one case's host leak into the next and make the "unconfigured"
 * expectations pass or fail depending on file order. Each case therefore
 * re-imports the module after `vi.resetModules()`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

async function loadRuntime(): Promise<typeof import('./runtime')> {
  return await import('./runtime')
}

function fakeWorker(): Worker {
  return { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker
}

beforeEach(() => {
  vi.resetModules()
})

describe('createEngineWorker', () => {
  it('throws, naming the engine kind, when the host never injected a factory', async () => {
    const { createEngineWorker } = await loadRuntime()

    // Failing loudly beats spawning nothing: an adapter that reaches this point
    // was imported without the app's runtime module, and the alternative is a
    // hang on the first invoke with no clue which engine never got a worker.
    expect(() => createEngineWorker('whisper')).toThrow(/No worker source configured for "whisper"/)
  })

  it('passes the kind to the host factory and returns the worker it built', async () => {
    const { configureInferenceRuntime, createEngineWorker } = await loadRuntime()
    const worker = fakeWorker()
    const createWorker = vi.fn(() => worker)

    configureInferenceRuntime({ createWorker })

    expect(createEngineWorker('kokoro')).toBe(worker)
    expect(createWorker).toHaveBeenCalledWith('kokoro')
  })

  it('propagates a factory failure instead of swallowing it', async () => {
    const { configureInferenceRuntime, createEngineWorker } = await loadRuntime()
    configureInferenceRuntime({
      createWorker: () => {
        throw new Error('worker script blocked by CSP')
      },
    })

    expect(() => createEngineWorker('laya')).toThrow('worker script blocked by CSP')
  })
})

describe('configureInferenceRuntime', () => {
  it('patches the configuration instead of replacing it', async () => {
    const { configureInferenceRuntime, createEngineWorker, getNativeModelCache } = await loadRuntime()
    const worker = fakeWorker()
    configureInferenceRuntime({ createWorker: () => worker })

    // A host that adds its native cache later must not have to re-declare the
    // worker factory it already handed over.
    const cache = {
      list: vi.fn(async () => ({ models: [], totalSizeBytes: 0 })),
      delete: vi.fn(async () => undefined),
    }
    configureInferenceRuntime({ nativeModelCache: cache })

    expect(createEngineWorker('needle')).toBe(worker)
    expect(getNativeModelCache()).toBe(cache)
  })

  it('replaces one key without disturbing the others', async () => {
    const { configureInferenceRuntime, createEngineWorker, updateInferenceStatus } = await loadRuntime()
    const first = fakeWorker()
    const second = fakeWorker()
    const updateStatus = vi.fn()

    configureInferenceRuntime({ createWorker: () => first, updateStatus })
    configureInferenceRuntime({ createWorker: () => second })

    expect(createEngineWorker('moss')).toBe(second)
    updateInferenceStatus('moss', { state: 'ready' })
    expect(updateStatus).toHaveBeenCalledWith('moss', { state: 'ready' })
  })
})

describe('status sinks', () => {
  it('forwards a patch to the host store', async () => {
    const { configureInferenceRuntime, updateInferenceStatus } = await loadRuntime()
    const updateStatus = vi.fn()
    configureInferenceRuntime({ updateStatus })

    updateInferenceStatus('kokoro-q4', { progress: { phase: 'download', percent: 42 } })

    expect(updateStatus).toHaveBeenCalledWith('kokoro-q4', { progress: { phase: 'download', percent: 42 } })
  })

  it('forwards a single model id when status is dropped', async () => {
    const { configureInferenceRuntime, removeInferenceStatus } = await loadRuntime()
    const removeStatus = vi.fn()
    configureInferenceRuntime({ removeStatus })

    removeInferenceStatus('kokoro-q4')

    expect(removeStatus).toHaveBeenCalledWith('kokoro-q4')
  })

  it('is a no-op, not a throw, when the host has no sinks', async () => {
    const { removeInferenceStatus, updateInferenceStatus } = await loadRuntime()

    // A browser-only host configures a worker factory and nothing else; the
    // adapters call these unconditionally and must not have to guard.
    expect(() => updateInferenceStatus('whisper', { state: 'ready' })).not.toThrow()
    expect(() => removeInferenceStatus('whisper')).not.toThrow()
  })
})

describe('getNativeModelCache', () => {
  it('reports no native cache when the host has none', async () => {
    const { getNativeModelCache } = await loadRuntime()

    // `null` rather than `undefined`: cache utilities test it before every call.
    expect(getNativeModelCache()).toBeNull()
  })
})
