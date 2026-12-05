import type { ConvertEngine, GenerateEngine } from './lifecycle'
import type { ConvertManifest, GenerateManifest } from './manifest'

import { beforeEach, describe, expect, it } from 'vitest'

import { INFERENCE_ENGINE_CONTRACT_VERSION } from './manifest'
import {
  findEngineManifests,
  getEngineManifest,
  hasEngine,
  listEngineManifests,
  registerEngine,
  registerEngines,
  resetEngineRegistry,
  resolveEngine,
} from './registry'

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
    ...overrides,
  }
}

function convertEngine(manifest: ConvertManifest): ConvertEngine<string, Uint8Array> {
  return {
    manifest,
    convert: async () => ({ ok: true, value: new Uint8Array() }),
    terminate: () => {},
  }
}

function generateEngine(manifest: GenerateManifest): GenerateEngine<string, string> {
  return {
    manifest,
    async* generate() {},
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
      load: () => generateEngine(wrong) as unknown as ConvertEngine<string, Uint8Array>,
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
