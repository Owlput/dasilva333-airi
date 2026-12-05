import type { ConvertEngine, DecideEngine, GenerateEngine, MeasureEngine } from './lifecycle'
import type { ConvertManifest, DecideManifest, GenerateManifest, MeasureManifest } from './manifest'

import { describe, expect, it } from 'vitest'

import {
  drainGenerate,
  isConvertEngine,
  isDecideEngine,
  isGenerateEngine,
  isMeasureEngine,
} from './lifecycle'
import { INFERENCE_ENGINE_CONTRACT_VERSION, isCompatibleEngineManifest } from './manifest'

const requirements = { worker: true }
const entry = { worker: '@proj-airi/inference-kokoro/kokoro/worker.ts' }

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
  }
  return {
    manifest,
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
})
