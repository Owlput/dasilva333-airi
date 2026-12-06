import type { AudioClip } from './artifacts'
import type { ConvertManifest } from './manifest'
import type { InferenceEngine } from './stream'

import { describe, expect, it } from 'vitest'

import { InferenceAbortError } from '../protocol'
import {
  InferenceContractError,
  streamFromProducer,
  toContractFailure,
  unwrapContractResult,
} from './lifecycle'
import { INFERENCE_ENGINE_CONTRACT_VERSION, isCompatibleEngineManifest } from './manifest'
import { unary } from './stream'

const requirements = { worker: true }
const entry = { worker: '@proj-airi/inference-kokoro/kokoro/worker.ts' }
// Required by the manifest: every engine publishes at least one model.
const catalog = { models: [{ id: 'stub-model', label: 'Stub model' }] }

function stubManifest(overrides: Partial<ConvertManifest> = {}): ConvertManifest {
  return {
    id: 'stub-tts',
    kind: 'convert',
    name: 'Stub TTS',
    engineVersion: '0.0.0',
    contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'audio',
    shape: 'unary',
    residency: 'resident',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements,
    entry,
    catalog,
    ...overrides,
  }
}

/**
 * An engine that answers one clip, without a worker of its own.
 *
 * The kind is only a manifest field now, so an `InferenceEngine` needs nothing
 * kind-shaped to be one: `invoke` is the whole surface, and `unary` is how an
 * engine whose answer is one value gets there.
 */
function stubEngine(overrides: Partial<ConvertManifest> = {}): InferenceEngine<'audio', string> {
  return {
    manifest: stubManifest(overrides),
    activate: async (options) => {
      if (options?.model === 'missing')
        return { ok: false, error: { code: 'LOAD_FAILED', message: 'no such model', recoverable: false } }
      return { ok: true, value: { model: options?.model ?? 'stub-default' } }
    },
    invoke: unary<'audio', string, AudioClip>(async input => ({
      ok: true,
      value: { samples: new Float32Array([input.length]), sampleRate: 24000, channels: 1 },
    })),
    terminate: () => {},
  }
}

describe('engine contract', () => {
  it('refuses a manifest built against another contract minor', () => {
    const manifest = stubManifest()

    expect(isCompatibleEngineManifest(manifest)).toBe(true)
    expect(isCompatibleEngineManifest({ ...manifest, contractVersion: { major: 0, minor: 2, patch: 0 } })).toBe(false)
    expect(isCompatibleEngineManifest({ ...manifest, contractVersion: { major: 1, minor: 0, patch: 0 } })).toBe(false)
  })

  it('activates against a catalog model id and reports what is resident', async () => {
    const activated = await stubEngine().activate!({ model: 'fp16-webgpu' })
    const refused = await stubEngine().activate!({ model: 'missing' })

    expect(activated).toEqual({ ok: true, value: { model: 'fp16-webgpu' } })
    expect(refused.ok).toBe(false)
    expect(refused.ok === false && refused.error.code).toBe('LOAD_FAILED')
  })

  it('translates a thrown error into the failure shape at the phase that threw', () => {
    expect(toContractFailure(new InferenceAbortError()).code).toBe('CANCELLED')
    // `AbortSignal.reason` is a DOMException named 'AbortError', not one of our
    // classes, and `throwIfAborted` rethrows it verbatim.
    expect(toContractFailure(new DOMException('This operation was aborted', 'AbortError')).code).toBe('CANCELLED')
    expect(toContractFailure(new Error('GPUOutOfMemoryError: out of memory'))).toMatchObject({ code: 'OOM', recoverable: false })
    // A wedge is a timeout, not a device loss, even though both restart the worker.
    expect(toContractFailure(new Error('inference: stream idle timeout')).code).toBe('TIMEOUT')
    expect(toContractFailure(new Error('Unsupported model type: moondream1'), 'load').code).toBe('LOAD_FAILED')
    expect(toContractFailure(new Error('cannot transcribe'), 'inference').code).toBe('INFERENCE_FAILED')
    // The default phase is inference: an engine that could not answer a call.
    expect(toContractFailure(new Error('something odd'))).toEqual({
      code: 'INFERENCE_FAILED',
      message: 'something odd',
      recoverable: false,
    })
  })

  it('unwraps a result at a boundary that cannot return one, keeping cancellation recognizable', () => {
    expect(unwrapContractResult({ ok: true, value: 7 })).toBe(7)

    const oom = () => unwrapContractResult({ ok: false, error: { code: 'OOM', message: 'vram', recoverable: false } })
    expect(oom).toThrow(InferenceContractError)

    // Downstream cancellation checks match on name === 'AbortError', so unwrapping
    // must re-raise the canonical error rather than a generic contract failure.
    const cancelled = () => unwrapContractResult({ ok: false, error: { code: 'CANCELLED', message: 'stop', recoverable: false } })
    expect(cancelled).toThrow(InferenceAbortError)
  })

  it('keeps a forwarded failure code instead of re-classifying it by message', () => {
    // A proxy window forwards what the leader reported. Re-deriving the code from
    // the message would lose OOM/DEVICE_LOST, which are the ones callers branch on.
    const forwarded = toContractFailure(new InferenceContractError({ code: 'DEVICE_LOST', message: 'gone', recoverable: true }))

    expect(forwarded).toEqual({ code: 'DEVICE_LOST', message: 'gone', recoverable: true })
  })

  it('bridges a push producer into a stream, ending on its terminal artifact', async () => {
    const events: string[] = []
    const stream = streamFromProducer<string>(async (emit) => {
      emit({ type: 'progress', progress: { phase: 'inference', percent: 0 } })
      await Promise.resolve()
      emit({ type: 'delta', text: 'ab' })
      emit({ type: 'delta', text: 'cd' })
      return 'abcd'
    })

    for await (const event of stream) {
      events.push(event.type === 'delta' ? event.text : event.type)
    }

    expect(events).toEqual(['progress', 'ab', 'cd', 'result'])
  })

  it('reports a rejecting producer as a terminal in-stream error', async () => {
    const seen: string[] = []
    for await (const event of streamFromProducer<string>(async (emit) => {
      emit({ type: 'delta', text: 'partial' })
      throw new Error('GPUOutOfMemoryError: out of memory')
    })) {
      seen.push(event.type)
    }

    // The stream ends after the failure: an error event is terminal, no result follows.
    expect(seen).toEqual(['delta', 'error'])
  })
})
