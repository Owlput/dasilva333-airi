import type { ConvertEngine, DecideEngine, GenerateEngine, MeasureEngine } from './lifecycle'
import type { ConvertManifest, DecideManifest, GenerateManifest, MeasureManifest } from './manifest'

import { describe, expect, it } from 'vitest'

import { InferenceAbortError } from '../protocol'
import {
  drainGenerate,
  InferenceContractError,
  isConvertEngine,
  isDecideEngine,
  isGenerateEngine,
  isMeasureEngine,
  streamFromProducer,
  toContractFailure,
  unwrapContractResult,
} from './lifecycle'
import { INFERENCE_ENGINE_CONTRACT_VERSION, isCompatibleEngineManifest } from './manifest'

const requirements = { worker: true }
const entry = { worker: '@proj-airi/inference-kokoro/kokoro/worker.ts' }
// Required by the manifest: every engine publishes at least one model.
const catalog = { models: [{ id: 'stub-model', label: 'Stub model' }] }

function convertEngine(): ConvertEngine<string, Uint8Array> {
  const manifest: ConvertManifest = {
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
  }
  return {
    manifest,
    activate: async (options) => {
      if (options?.model === 'missing')
        return { ok: false, error: { code: 'LOAD_FAILED', message: 'no such model', recoverable: false } }
      return { ok: true, value: { model: options?.model ?? 'stub-default' } }
    },
    convert: async input => ({ ok: true, value: new Uint8Array([input.length]) }),
    terminate: () => {},
  }
}

function generateEngine(): GenerateEngine<string, string> {
  const manifest: GenerateManifest = {
    id: 'stub-llm',
    kind: 'generate',
    name: 'Stub LLM',
    engineVersion: '0.0.0',
    contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'text',
    shape: 'streaming',
    residency: 'resident',
    determinism: 'sampled',
    statefulness: 'session',
    requirements,
    entry,
    catalog,
  }
  return {
    manifest,
    async* generate(input) {
      yield { type: 'delta', text: input.slice(0, 1) }
      yield { type: 'result', value: input.toUpperCase() }
    },
    terminate: () => {},
  }
}

function decideEngine(): DecideEngine<string, 'keep' | 'drop'> {
  const manifest: DecideManifest = {
    id: 'stub-gate',
    kind: 'decide',
    name: 'Stub Gate',
    engineVersion: '0.0.0',
    contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'label',
    shape: 'unary',
    residency: 'perCall',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements,
    entry,
    catalog,
  }
  return {
    manifest,
    decide: async () => ({ ok: true, value: 'keep' }),
    terminate: () => {},
  }
}

function measureEngine(): MeasureEngine<Float32Array, number> {
  const manifest: MeasureManifest = {
    id: 'stub-vad',
    kind: 'measure',
    name: 'Stub VAD',
    engineVersion: '0.0.0',
    contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
    reads: ['audio'],
    writes: 'signal',
    shape: 'continuous',
    residency: 'alwaysOn',
    determinism: 'deterministic',
    statefulness: 'session',
    requirements,
    entry,
    catalog,
  }
  return {
    manifest,
    async* measure() {
      yield { type: 'reading', at: 0, value: 0.5 }
      yield { type: 'reading', at: 20, value: 0.75 }
    },
    terminate: () => {},
  }
}

describe('engine contract', () => {
  it('names one kind per engine and narrows on it', () => {
    const engines = [convertEngine(), generateEngine(), decideEngine(), measureEngine()]

    expect(engines.map(engine => engine.manifest.kind)).toEqual(['convert', 'generate', 'decide', 'measure'])
    expect(engines.filter(isConvertEngine)).toHaveLength(1)
    expect(engines.filter(isGenerateEngine)).toHaveLength(1)
    expect(engines.filter(isDecideEngine)).toHaveLength(1)
    expect(engines.filter(isMeasureEngine)).toHaveLength(1)
  })

  it('converts to one artifact and reports it as a result', async () => {
    const result = await convertEngine().convert('hello')

    expect(result.ok).toBe(true)
    expect(result.ok && result.value).toHaveLength(1)
  })

  it('drains a generator to its terminal value, discarding deltas', async () => {
    const result = await drainGenerate(generateEngine().generate('hi'))

    expect(result).toEqual({ ok: true, value: 'HI' })
  })

  it('reports a stream that ends without a result as a failure, not a throw', async () => {
    async function* endsEarly() {
      yield { type: 'delta' as const, text: 'h' }
    }

    const result = await drainGenerate(endsEarly())

    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error.code).toBe('INFERENCE_FAILED')
  })

  it('turns an in-stream failure into the same result shape, without waiting for a result', async () => {
    // A stream has no return value to carry a failure, so a generator that fails
    // mid-flight says so in the stream and `drainGenerate` hands it back exactly
    // as a non-streaming call would.
    async function* failsMidway() {
      yield { type: 'delta' as const, text: 'partial' }
      yield { type: 'error' as const, error: { code: 'OOM' as const, message: 'vram', recoverable: false } }
    }

    const result = await drainGenerate(failsMidway())

    expect(result).toEqual({ ok: false, error: { code: 'OOM', message: 'vram', recoverable: false } })
  })

  it('measures with timestamps and no terminal answer', async () => {
    const readings = []
    for await (const event of measureEngine().measure(new Float32Array()))
      readings.push(event)

    expect(readings.map(reading => reading.at)).toEqual([0, 20])
    expect(readings.map(reading => reading.value)).toEqual([0.5, 0.75])
  })

  it('refuses a manifest built against another contract minor', () => {
    const manifest = convertEngine().manifest

    expect(isCompatibleEngineManifest(manifest)).toBe(true)
    expect(isCompatibleEngineManifest({ ...manifest, contractVersion: { major: 0, minor: 2, patch: 0 } })).toBe(false)
    expect(isCompatibleEngineManifest({ ...manifest, contractVersion: { major: 1, minor: 0, patch: 0 } })).toBe(false)
  })

  it('activates against a catalog model id and reports what is resident', async () => {
    const activated = await convertEngine().activate!({ model: 'fp16-webgpu' })
    const refused = await convertEngine().activate!({ model: 'missing' })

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
