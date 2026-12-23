import type { AudioClip } from './artifacts'
import type { ConvertManifest, DecideManifest, GenerateManifest } from './manifest'
import type { InferenceProvider } from './stream'

import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest'

import { settle } from '../consume'
import { INFERENCE_PROVIDER_CONTRACT_VERSION } from './manifest'
import { DEFAULT_PROVIDER_PROFILE_ID } from './profile'
import {
  findProviderManifests,
  findProviders,
  getProviderManifest,
  getProviderSettings,
  hasProvider,
  listProviderManifests,
  registerProvider,
  registerProviders,
  resetProviderRegistry,
  resolveProvider,
} from './registry'
import { unary } from './stream'

function convertManifest(overrides: Partial<ConvertManifest> = {}): ConvertManifest {
  return {
    id: 'stub-tts',
    kind: 'convert',
    name: 'Stub TTS',
    providerVersion: '0.0.0',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'audio',
    shape: 'unary',
    residency: 'resident',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements: { wasm: true, worker: true },
    ...overrides,
  }
}

function generateManifest(overrides: Partial<GenerateManifest> = {}): GenerateManifest {
  return {
    id: 'stub-llm',
    kind: 'generate',
    name: 'Stub LLM',
    providerVersion: '0.0.0',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'text',
    shape: 'streaming',
    residency: 'resident',
    determinism: 'sampled',
    statefulness: 'stateless',
    requirements: { webgpu: true, opfs: true, worker: true },
    ...overrides,
  }
}

function convertProvider(manifest: ConvertManifest): InferenceProvider<'audio', string, Uint8Array> {
  return {
    manifest,
    invoke: unary<'audio', string, Uint8Array>(async () => ({
      ok: true,
      value: new Uint8Array(),
    })),
    terminate: () => {},
  }
}

function decideManifest(overrides: Partial<DecideManifest> = {}): DecideManifest {
  return {
    id: 'stub-laya',
    kind: 'decide',
    name: 'Stub Laya',
    providerVersion: '0.0.0',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['text'],
    writes: 'label',
    shape: 'unary',
    residency: 'resident',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements: { wasm: true, worker: true },
    ...overrides,
  }
}

function generateProvider(manifest: GenerateManifest): InferenceProvider<'text', string> {
  return {
    manifest,
    // Never drained by these tests: the registry resolves providers, it does not run
    // them, and `findProviders` narrows what a caller may then invoke.
    async* invoke() {},
    terminate: () => {},
  }
}

/** Register the two shapes the queries below need. */
function registerDefaults(): void {
  const tts = convertManifest()
  const llm = generateManifest()
  registerProviders([
    {
      manifest: tts,
      load: () => convertProvider(tts),
    },
    {
      manifest: llm,
      load: () => generateProvider(llm),
    },
  ])
}

beforeEach(() => {
  resetProviderRegistry()
})

describe('provider registry', () => {
  it('resolves a provider by the id its manifest declares', async () => {
    const manifest = convertManifest()
    const provider = convertProvider(manifest)
    registerProvider({
      manifest,
      load: () => provider,
    })

    await expect(resolveProvider('stub-tts')).resolves.toBe(provider)
    expect(hasProvider('stub-tts')).toBe(true)
    expect(getProviderManifest('stub-tts')).toBe(manifest)
  })

  it('awaits an async loader', async () => {
    const manifest = convertManifest()
    const provider = convertProvider(manifest)
    registerProvider({
      manifest,
      load: async () => provider,
    })

    await expect(resolveProvider('stub-tts')).resolves.toBe(provider)
  })

  it('propagates a loader failure instead of swallowing it', async () => {
    registerProvider({
      manifest: convertManifest(),
      load: () => {
        throw new Error('worker refused to spawn')
      },
    })

    await expect(resolveProvider('stub-tts')).rejects.toThrow('worker refused to spawn')
  })

  it('lists providers in registration order', () => {
    registerDefaults()
    expect(listProviderManifests().map(manifest => manifest.id)).toEqual(['stub-tts', 'stub-llm'])
  })

  it('answers a capability question instead of a name', () => {
    registerDefaults()

    expect(findProviderManifests({ kind: 'convert' }).map(m => m.id)).toEqual(['stub-tts'])
    expect(findProviderManifests({ kind: 'generate', writes: 'text' }).map(m => m.id)).toEqual(['stub-llm'])
    expect(findProviderManifests({ residency: 'resident' })).toHaveLength(2)
    expect(findProviderManifests({ residency: 'perCall' })).toEqual([])
    expect(findProviderManifests({ determinism: 'deterministic' }).map(m => m.id)).toEqual(['stub-tts'])
  })

  it('answers resolvable providers, with the iterator narrowed by the query', async () => {
    // The manifest says audio; the loader answers a provider that streams a clip. The
    // query's literal `writes` decides the value type, so nothing here names an
    // provider and the artifact is `AudioClip` rather than `unknown`.
    const manifest = convertManifest()
    const clip: AudioClip = {
      samples: new Float32Array([0, 0.5]),
      sampleRate: 24000,
      channels: 1,
    }
    const streamable: InferenceProvider<'audio', string, AudioClip> = {
      manifest,
      async* invoke() {
        yield { value: clip, done: true }
      },
      terminate: () => {},
    }
    registerProvider({
      manifest,
      load: () => streamable,
    })

    const found = await findProviders({ writes: 'audio' })

    expectTypeOf(found).toEqualTypeOf<InferenceProvider<'audio'>[]>()
    expect(found.map(provider => provider.manifest.id)).toEqual(['stub-tts'])
    await expect(settle(found[0].invoke('hello', { profileId: DEFAULT_PROVIDER_PROFILE_ID }))).resolves.toEqual(clip)
  })

  it('answers the erased floor for a label, which the caller narrows itself', async () => {
    // A decision is a structured record, not a string, so the modality value is
    // `unknown`: the query cannot know which set the provider answers from.
    // A provider narrows it for a caller holding its own type; capability callers must
    // also narrow explicitly.
    const manifest = decideManifest()
    const decision = { choice: 'ignore' as const, confidence: 0.9 }
    const streamable: InferenceProvider<'label', unknown, { choice: string, confidence: number }> = {
      manifest,
      async* invoke() {
        yield { value: decision, done: true }
      },
      terminate: () => {},
    }
    registerProvider({
      manifest,
      load: () => streamable,
    })

    const [decider] = await findProviders({ writes: 'label' })
    const outcome = await settle(decider.invoke({ state: 'frame', questions: {} }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

    expectTypeOf(outcome).toEqualTypeOf<unknown>()
    // The narrowing the consumer writes — and the reason the artifact type exists:
    // the stream said "some outcome", so the fields are only readable once narrowed.
    expect((outcome as { choice: string }).choice).toBe('ignore')
    expect(outcome).toEqual(decision)
  })

  it('treats reads as coverage, so a multimodal provider answers a single-modality request', () => {
    const both = generateManifest({
      id: 'stub-vlm',
      reads: ['text', 'image'],
      writes: 'text',
    })
    registerProvider({
      manifest: both,
      load: () => generateProvider(both),
    })

    expect(findProviderManifests({
      reads: ['image'],
    }).map(m => m.id)).toEqual(['stub-vlm'])
    expect(findProviderManifests({
      reads: ['text'],
    }).map(m => m.id)).toEqual(['stub-vlm'])
    expect(findProviderManifests({
      reads: ['text', 'audio'],
    })).toEqual([])
  })

  it('excludes a provider whose requirement the device explicitly lacks', () => {
    registerDefaults()

    expect(findProviderManifests({
      capabilities: { webgpu: false },
    }).map(m => m.id)).toEqual(['stub-tts'])
    expect(findProviderManifests({
      capabilities: { wasm: false },
    }).map(m => m.id)).toEqual(['stub-llm'])
  })

  it('keeps a provider when the device was never probed', () => {
    registerDefaults()

    // Unknown is not unavailable: an unprobed host lists everything.
    expect(findProviderManifests({ capabilities: {} })).toHaveLength(2)
  })

  it('refuses a provider built against another contract revision', () => {
    const manifest = convertManifest({
      contractVersion: { major: 0, minor: 99, patch: 0 },
    })

    expect(() => registerProvider({
      manifest,
      load: () => convertProvider(manifest),
    }))
      .toThrow(/contract/)
    expect(hasProvider('stub-tts')).toBe(false)
  })

  it('refuses a second provider claiming an id as another kind', () => {
    registerDefaults()

    const impostor = generateManifest({ id: 'stub-tts' })
    expect(() => registerProvider({
      manifest: impostor,
      load: () => generateProvider(impostor),
    }))
      .toThrow(/claimed|claiming one id/)
  })

  it('replaces a same-kind registration, so a re-evaluated binding module does not fail', () => {
    const first = convertManifest()
    registerProvider({
      manifest: first,
      load: () => convertProvider(first),
    })

    const second = convertManifest({ name: 'Stub TTS, reloaded' })
    const replacement = convertProvider(second)
    registerProvider({
      manifest: second,
      load: () => replacement,
    })

    expect(getProviderManifest('stub-tts')).toBe(second)
    expect(listProviderManifests()).toHaveLength(1)
    // The loader is swapped with the manifest: the old one is stale after a reload.
    return expect(resolveProvider('stub-tts')).resolves.toBe(replacement)
  })

  it('throws for an unregistered id and names the binding site', async () => {
    await expect(resolveProvider('nope')).rejects.toThrow(/No provider is registered as "nope"/)
  })

  it('throws when a loader returns a different provider than it was registered under', async () => {
    const registered = convertManifest()
    const wrong = generateManifest()
    registerProvider({
      manifest: registered,
      // A copy-paste slip at the binding site; silent under a loose lookup.
      load: () => generateProvider(wrong),
    })

    await expect(resolveProvider('stub-tts')).rejects.toThrow(/resolved to a "stub-llm" provider/)
  })

  it('requires a manifest id', () => {
    const manifest = convertManifest({ id: '' })
    expect(() => registerProvider({
      manifest,
      load: () => convertProvider(manifest),
    }))
      .toThrow(/needs a manifest id/)
  })

  it('clears every registration', () => {
    registerDefaults()
    resetProviderRegistry()

    expect(listProviderManifests()).toEqual([])
    expect(hasProvider('stub-tts')).toBe(false)
  })

  it('answers the form a provider\'s profiles are drawn with, without resolving it', () => {
    const manifest = convertManifest()
    let loads = 0
    registerProvider({
      manifest,
      load: () => {
        loads++
        return convertProvider(manifest)
      },
      settings: {
        fields: [
          {
            id: 'baseUrl',
            label: 'Base URL',
            kind: 'string',
            required: true,
          },
        ],
      },
    })

    // The declaration is what a settings surface draws and validates against before an
    // instance exists — a remote provider would otherwise have to be constructed
    // before its first credential could be typed.
    expect(getProviderSettings('stub-tts')?.fields.map(field => field.id)).toEqual(['baseUrl'])
    expect(loads).toBe(0)
  })

  it('answers no form for a provider with nothing to configure', () => {
    const manifest = convertManifest()
    registerProvider({
      manifest,
      load: () => convertProvider(manifest),
    })

    expect(getProviderSettings('stub-tts')).toBeUndefined()
    expect(getProviderSettings('nope')).toBeUndefined()
  })
})
