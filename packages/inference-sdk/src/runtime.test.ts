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

beforeEach(() => {
  vi.resetModules()
})

describe('configureInferenceRuntime', () => {
  it('patches the configuration instead of replacing it', async () => {
    const { configureInferenceRuntime, getNativeModelCache, updateInferenceStatus } = await loadRuntime()
    const updateStatus = vi.fn()
    configureInferenceRuntime({ updateStatus })

    // A host that adds its native cache later must not have to re-declare the
    // status sink it already handed over.
    const cache = {
      list: vi.fn(async () => ({ models: [], totalSizeBytes: 0 })),
      delete: vi.fn(async () => undefined),
    }
    configureInferenceRuntime({ nativeModelCache: cache })

    updateInferenceStatus('needle-2', { state: 'ready' })
    expect(updateStatus).toHaveBeenCalledWith('needle-2', { state: 'ready' })
    expect(getNativeModelCache()).toBe(cache)
  })

  it('replaces one key without disturbing the others', async () => {
    const { configureInferenceRuntime, removeInferenceStatus, updateInferenceStatus } = await loadRuntime()
    const first = vi.fn()
    const second = vi.fn()
    const removeStatus = vi.fn()

    configureInferenceRuntime({ removeStatus, updateStatus: first })
    configureInferenceRuntime({ updateStatus: second })

    updateInferenceStatus('moss', { state: 'ready' })
    removeInferenceStatus('moss')

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith('moss', { state: 'ready' })
    expect(removeStatus).toHaveBeenCalledWith('moss')
  })
})

describe('status sinks', () => {
  it('forwards a patch to the host store', async () => {
    const { configureInferenceRuntime, updateInferenceStatus } = await loadRuntime()
    const updateStatus = vi.fn()
    configureInferenceRuntime({ updateStatus })

    updateInferenceStatus('kokoro-q4', {
      progress: { phase: 'download', percent: 42 },
    })

    expect(updateStatus).toHaveBeenCalledWith('kokoro-q4', {
      progress: { phase: 'download', percent: 42 },
    })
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

    // A host that configured nothing still runs the providers: the adapters call
    // these unconditionally and must not have to guard.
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
