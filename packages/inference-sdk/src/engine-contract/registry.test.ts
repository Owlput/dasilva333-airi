import type { AudioClip } from './artifacts'
import type { ConvertManifest, DecideManifest, GenerateManifest } from './manifest'
import type { InferenceEngine } from './stream'

import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest'

import { settle } from '../consume'
import { INFERENCE_ENGINE_CONTRACT_VERSION } from './manifest'
import {
  findEngineManifests,
  findEngines,
  getEngineManifest,
  hasEngine,
  listEngineManifests,
  registerEngine,
  registerEngines,
  resetEngineRegistry,
  resolveEngine,
} from './registry'
import { unary } from './stream'

function convertManifest(overrides: Partial<ConvertManifest> = {}): ConvertManifest {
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
    requirements: { wasm: true, worker: true },
    entry: { worker: '@proj-airi/inference-kokoro/kokoro/worker.ts' },
    catalog: { models: [{ id: 'stub-model' }] },
    ...overrides,
  }
}

function generateManifest(overrides: Partial<GenerateManifest> = {}): GenerateManifest {
  return {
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
    statefulness: 'stateless',
    requirements: { webgpu: true, opfs: true, worker: true },
    entry: { worker: '@proj-airi/inference-web-rwkv/web-rwkv/worker.ts' },
    catalog: { models: [{ id: 'stub-model' }] },
    ...overrides,
  }
}

function convertEngine(manifest: ConvertManifest): InferenceEngine<'audio', string, Uint8Array> {
  return {
    manifest,
    invoke: unary<'audio', string, Uint8Array>(async () => ({ ok: true, value: new Uint8Array() })),
    terminate: () => {},
  }
}

function decideManifest(overrides: Partial<DecideManifest> = {}): DecideManifest {
  return {
    id: 'stub-laya',
    kind: 'decide',
    name: 'Stub Laya',
    engineVersion: '0.0.0',
    contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'label',
    shape: 'unary',
    residency: 'resident',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements: { wasm: true, worker: true },
    entry: { worker: '@proj-airi/inference-onnxruntime/laya/worker.ts' },
    catalog: { models: [{ id: 'stub-model' }] },
    ...overrides,
  }
}

function generateEngine(manifest: GenerateManifest): InferenceEngine<'text', string> {
  return {
    manifest,
    // Never drained by these tests: the registry resolves engines, it does not run
    // them, and `findEngines` narrows what a caller may then invoke.
    async* invoke() {},
    terminate: () => {},
  }
}

/** Register the two shapes the queries below need. */
function registerDefaults(): void {
  const tts = convertManifest()
  const llm = generateManifest()
  registerEngines([
    { manifest: tts, load: () => convertEngine(tts) },
    { manifest: llm, load: () => generateEngine(llm) },
  ])
}

beforeEach(() => {
  resetEngineRegistry()
})

describe('engine registry', () => {
  it('resolves an engine by the id its manifest declares', async () => {
    const manifest = convertManifest()
    const engine = convertEngine(manifest)
    registerEngine({ manifest, load: () => engine })

    await expect(resolveEngine('stub-tts')).resolves.toBe(engine)
    expect(hasEngine('stub-tts')).toBe(true)
    expect(getEngineManifest('stub-tts')).toBe(manifest)
  })

  it('awaits an async loader', async () => {
    const manifest = convertManifest()
    const engine = convertEngine(manifest)
    registerEngine({ manifest, load: async () => engine })

    await expect(resolveEngine('stub-tts')).resolves.toBe(engine)
  })

  it('propagates a loader failure instead of swallowing it', async () => {
    registerEngine({
      manifest: convertManifest(),
      load: () => {
        throw new Error('worker refused to spawn')
      },
    })

    await expect(resolveEngine('stub-tts')).rejects.toThrow('worker refused to spawn')
  })

  it('lists engines in registration order', () => {
    registerDefaults()
    expect(listEngineManifests().map(manifest => manifest.id)).toEqual(['stub-tts', 'stub-llm'])
  })

  it('answers a capability question instead of a name', () => {
    registerDefaults()

    expect(findEngineManifests({ kind: 'convert' }).map(m => m.id)).toEqual(['stub-tts'])
    expect(findEngineManifests({ kind: 'generate', writes: 'text' }).map(m => m.id)).toEqual(['stub-llm'])
    expect(findEngineManifests({ residency: 'resident' })).toHaveLength(2)
    expect(findEngineManifests({ residency: 'perCall' })).toEqual([])
    expect(findEngineManifests({ determinism: 'deterministic' }).map(m => m.id)).toEqual(['stub-tts'])
  })

  it('answers resolvable engines, with the iterator narrowed by the query', async () => {
    // The manifest says audio; the loader answers an engine that streams a clip. The
    // query's literal `writes` decides the value type, so nothing here names an
    // engine and the artifact is `AudioClip` rather than `unknown`.
    const manifest = convertManifest()
    const clip: AudioClip = { samples: new Float32Array([0, 0.5]), sampleRate: 24000, channels: 1 }
    const streamable: InferenceEngine<'audio', string, AudioClip> = {
      manifest,
      async* invoke() {
        yield { value: clip, done: true }
      },
      terminate: () => {},
    }
    registerEngine({ manifest, load: () => streamable })

    const found = await findEngines({ writes: 'audio' })

    expectTypeOf(found).toEqualTypeOf<InferenceEngine<'audio'>[]>()
    expect(found.map(engine => engine.manifest.id)).toEqual(['stub-tts'])
    await expect(settle(found[0].invoke('hello'))).resolves.toEqual(clip)
  })

  it('answers the erased floor for a label, which the caller narrows itself', async () => {
    // A decision is a structured record, not a string, so the modality's value is
    // `unknown`: the query cannot know which set the engine answers from. An engine
    // narrows it for a caller that holds the engine's own type; one that arrived by
    // capability does the narrowing, and `unknown` is what forces it to be explicit.
    const manifest = decideManifest()
    const decision = { choice: 'ignore' as const, confidence: 0.9 }
    const streamable: InferenceEngine<'label', unknown, { choice: string, confidence: number }> = {
      manifest,
      async* invoke() {
        yield { value: decision, done: true }
      },
      terminate: () => {},
    }
    registerEngine({ manifest, load: () => streamable })

    const [decider] = await findEngines({ writes: 'label' })
    const outcome = await settle(decider.invoke({ state: 'frame', questions: {} }))

    expectTypeOf(outcome).toEqualTypeOf<unknown>()
    // The narrowing the consumer writes — and the reason the artifact type exists:
    // the stream said "some outcome", so the fields are only readable once narrowed.
    expect((outcome as { choice: string }).choice).toBe('ignore')
    expect(outcome).toEqual(decision)
  })

  it('treats reads as coverage, so a multimodal engine answers a single-modality request', () => {
    const both = generateManifest({ id: 'stub-vlm', reads: ['text', 'image'], writes: 'text' })
    registerEngine({ manifest: both, load: () => generateEngine(both) })

    expect(findEngineManifests({ reads: ['image'] }).map(m => m.id)).toEqual(['stub-vlm'])
    expect(findEngineManifests({ reads: ['text'] }).map(m => m.id)).toEqual(['stub-vlm'])
    expect(findEngineManifests({ reads: ['text', 'audio'] })).toEqual([])
  })

  it('excludes an engine whose requirement the device explicitly lacks', () => {
    registerDefaults()

    expect(findEngineManifests({ capabilities: { webgpu: false } }).map(m => m.id)).toEqual(['stub-tts'])
    expect(findEngineManifests({ capabilities: { wasm: false } }).map(m => m.id)).toEqual(['stub-llm'])
  })

  it('keeps an engine when the device was never probed', () => {
    registerDefaults()

    // Unknown is not unavailable: an unprobed host lists everything.
    expect(findEngineManifests({ capabilities: {} })).toHaveLength(2)
  })

  it('refuses an engine built against another contract revision', () => {
    const manifest = convertManifest({
      contractVersion: { major: 0, minor: 99, patch: 0 },
    })

    expect(() => registerEngine({ manifest, load: () => convertEngine(manifest) }))
      .toThrow(/contract/)
    expect(hasEngine('stub-tts')).toBe(false)
  })

  it('refuses a second engine claiming an id as another kind', () => {
    registerDefaults()

    const impostor = generateManifest({ id: 'stub-tts' })
    expect(() => registerEngine({ manifest: impostor, load: () => generateEngine(impostor) }))
      .toThrow(/claimed|claiming one id/)
  })

  it('replaces a same-kind registration, so a re-evaluated binding module does not fail', () => {
    const first = convertManifest()
    registerEngine({ manifest: first, load: () => convertEngine(first) })

    const second = convertManifest({ name: 'Stub TTS, reloaded' })
    const replacement = convertEngine(second)
    registerEngine({ manifest: second, load: () => replacement })

    expect(getEngineManifest('stub-tts')).toBe(second)
    expect(listEngineManifests()).toHaveLength(1)
    // The loader is swapped with the manifest: the old one is stale after a reload.
    return expect(resolveEngine('stub-tts')).resolves.toBe(replacement)
  })

  it('throws for an unregistered id and names the binding site', async () => {
    await expect(resolveEngine('nope')).rejects.toThrow(/No engine is registered as "nope"/)
  })

  it('throws when a loader returns a different engine than it was registered under', async () => {
    const registered = convertManifest()
    const wrong = generateManifest()
    registerEngine({
      manifest: registered,
      // A copy-paste slip at the binding site; silent under a loose lookup.
      load: () => generateEngine(wrong),
    })

    await expect(resolveEngine('stub-tts')).rejects.toThrow(/resolved to a "stub-llm" engine/)
  })

  it('requires a manifest id', () => {
    const manifest = convertManifest({ id: '' })
    expect(() => registerEngine({ manifest, load: () => convertEngine(manifest) }))
      .toThrow(/needs a manifest id/)
  })

  it('clears every registration', () => {
    registerDefaults()
    resetEngineRegistry()

    expect(listEngineManifests()).toEqual([])
    expect(hasEngine('stub-tts')).toBe(false)
  })
})
