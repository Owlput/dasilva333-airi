import type { InferenceApi } from '@proj-airi/inference-sdk/inference-api'
import type { HostSharedValueInterface, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import type { VRMStore } from '../settings'

import {
  findProviders,
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  registerProvider,
  resetProviderRegistry,
} from '@proj-airi/inference-sdk/provider-contract'
import { resetProviderPluginServices } from '@proj-airi/inference-sdk/provider-plugin'
import { afterEach, describe, expect, it } from 'vitest'

import { FLOWMDM_PROVIDER_ID, generateFlowmdmMotion, generateMotion, generateProceduralMotion } from './generate'

const inference = { findProviders } as InferenceApi
const sdkLookup = { lookupSdk: <T>(identity: string): T | undefined => identity === 'inference' ? inference as unknown as T : undefined }

const VALID_SPEC = {
  name: 'nod_yes',
  duration: 2,
  loop: false,
  tracks: {
    head: [
      {
        t: 0,
        r: [0, 0, 0],
      },
      {
        t: 0.5,
        r: [18, 0, 0],
      },
      {
        t: 1.2,
        r: [0, 0, 0],
      },
    ],
  },
  hips: [],
  expressions: {
    happy: [
      { t: 0, w: 0 },
      { t: 0.4, w: 0.6 },
    ],
  },
}

function gltfMagic(bytes: Uint8Array): string {
  return String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
}

/** A scripted text engine in the SDK registry; records every request. */
function registerTextEngine(
  id: string,
  answers: Array<string | (() => never)>,
  seen: Array<{ modelId: string, messages: Array<{ content: string }> }>,
  loaded: { model?: string } | null = { model: 'stub-text-model' },
) {
  registerProvider({
    manifest: {
      id,
      kind: 'generate',
      name: `${id} (stub)`,
      providerVersion: '0.0.0',
      contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
      reads: ['text'],
      writes: 'text',
      shape: 'streaming',
      residency: 'resident',
      determinism: 'sampled',
      statefulness: 'stateless',
      requirements: { webgpu: true },
    },
    load: () => ({
      manifest: { id },
      // The provider's own state: which model it has resident (WebLLM exposes
      // `loaded` the same way). The driver asks the provider, never the host.
      loaded,
      invoke: (input: { modelId: string, messages: Array<{ content: string }> }) => {
        seen.push(structuredClone(input))
        const answer = answers[seen.length - 1] ?? answers.at(-1)!
        return (async function* () {
          // Mirrors the real fromText adapter: deltas first, the done item whole.
          if (typeof answer === 'function') {
            answer()
            return
          }
          yield {
            value: answer.slice(0, 5),
            done: false,
          }
          yield { value: answer, done: true }
        })()
      },
    }) as never,
  })
}

/** A minimal in-memory VRMStore: enough for the driver's settings records. */
function memoryStore(settings: Record<string, unknown> = {}): VRMStore {
  const live: Record<string, unknown> = { ...settings }
  const persisted: Record<string, unknown> = { ...settings }
  const storage: HostStorageInterface = {
    get: async <T>(key: string) => persisted[key] as T | undefined,
    set: async <T>(key: string, value: T) => {
      persisted[key] = value
    },
    getBytes: async () => undefined,
    setBytes: async () => {},
    remove: async (key: string) => {
      delete persisted[key]
    },
    keys: async () => Object.keys(persisted),
    watch: () => () => {},
  }
  const sharedValue: HostSharedValueInterface = {
    get: <T>(key: string) => live[key] as T | undefined,
    set: <T>(key: string, value: T) => {
      live[key] = value
    },
    remove: (key: string) => {
      delete live[key]
    },
    watch: () => () => {},
    sync: () => {},
  }
  return { storage, sharedValue }
}

describe('generateProceduralMotion (the driver speaking only the SDK registry)', () => {
  afterEach(() => {
    resetProviderRegistry()
    resetProviderPluginServices()
  })

  it('turns a one-shot valid answer into compiled VRMA bytes', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen)
    const logs: string[] = []

    const motion = await generateProceduralMotion('nod yes', {
      sdkLookup,
      onLog: m => logs.push(m),
    })

    expect(motion.name).toBe('nod_yes')
    expect(gltfMagic(motion.buffer)).toBe('glTF')
    expect(seen).toHaveLength(1)
    // The request's model is the model the provider says it has resident.
    expect(seen[0].modelId).toBe('stub-text-model')
    // The domain prompt is the driver's: the VRMA system prompt naming the
    // skeleton goes first, with the caller's prompt as the user line.
    expect(seen[0].messages[0].content).toContain('rightUpperArm')
    expect(seen[0].messages[1]).toEqual({ role: 'user', content: 'Create a motion animation for: nod yes' })
    expect(logs.some(l => l.includes('web-llm engine'))).toBe(true)
  })

  it('forgives fenced and prose-wrapped JSON', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [`Here you go:\n\`\`\`json\n${JSON.stringify(VALID_SPEC)}\n\`\`\`\nEnjoy!`], seen)
    const motion = await generateProceduralMotion('nod', { sdkLookup })
    expect(gltfMagic(motion.buffer)).toBe('glTF')
  })

  it('re-asks with the validation failure appended to the transcript', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      'not json at all',
      JSON.stringify(VALID_SPEC),
    ], seen)
    const logs: string[] = []

    const motion = await generateProceduralMotion('nod', {
      sdkLookup,
      onLog: m => logs.push(m),
    })

    expect(gltfMagic(motion.buffer)).toBe('glTF')
    expect(logs.some(l => l.includes('attempt 2/3'))).toBe(true)
    // One transcript grows in place; the engine sees its own failure and the
    // validator's exact complaint.
    expect(seen).toHaveLength(2)
    expect(seen[1].messages.length).toBeGreaterThan(seen[0].messages.length)
    expect(seen[1].messages.at(-2)).toEqual({ role: 'assistant', content: 'not json at all' })
    expect(seen[1].messages.at(-1)!.content).toContain('failed validation')
  })

  it('fails the call, not silently, when every attempt is garbage', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', ['{}', '{"name": 42}', 'nope'], seen)
    await expect(generateProceduralMotion('nod', { sdkLookup })).rejects.toThrowError(/after 3 attempts/)
    expect(seen).toHaveLength(3)
  })

  it('surfaces a transport failure rather than retrying around it', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      () => {
        throw new Error('engine offline')
      },
    ], seen)
    await expect(generateProceduralMotion('nod', { sdkLookup })).rejects.toThrowError('engine offline')
  })

  it('filters the capability query result by the driver-approved provider name', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('other-llm', [
      'wrong provider',
    ], seen)
    registerTextEngine('web-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen)
    const motion = await generateProceduralMotion('nod', { sdkLookup })
    expect(gltfMagic(motion.buffer)).toBe('glTF')
    expect(seen[0].modelId).toBe('stub-text-model')
  })

  it('names the registry as the cause when no engine answers', async () => {
    await expect(generateProceduralMotion('nod', { sdkLookup })).rejects.toThrowError(/No `web-llm` provider satisfies text motion generation/)
  })

  it('reports a provider that has no model loaded as an error', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen, null)
    await expect(generateProceduralMotion('nod', { sdkLookup })).rejects.toThrowError(/no model loaded yet/)
    expect(seen).toHaveLength(0)
  })

  it('generateMotion reads its engine from the driver\'s own settings.motion (default: procedural)', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen)
    const motion = await generateMotion('nod yes', {
      sdkLookup,
      store: memoryStore(),
    })
    expect(gltfMagic(motion.buffer)).toBe('glTF')
    expect(seen).toHaveLength(1)
  })

  it('reports inference-unavailable without breaking when the adapter supplies no SDK lookup', async () => {
    await expect(generateProceduralMotion('nod', {})).rejects.toThrowError(/inference SDK is unavailable/)
    await expect(generateFlowmdmMotion('nod', {})).rejects.toThrowError(/inference SDK is unavailable/)
    await expect(generateMotion('nod', { store: memoryStore() })).rejects.toThrowError(/inference SDK is unavailable/)
  })

  it('treats a failed SDK lookup as unavailable', async () => {
    const failingLookup = {
      lookupSdk: () => {
        throw new Error('platform unavailable')
      },
    }
    await expect(generateProceduralMotion('nod', { sdkLookup: failingLookup }))
      .rejects
      .toThrowError(/inference SDK is unavailable/)
  })
})

describe('generateFlowmdmMotion (inference API and driver-owned pure exporter)', () => {
  afterEach(() => {
    resetProviderRegistry()
  })

  function registerFlowmdmStub(onInvoke?: (input: any) => void) {
    registerProvider({
      manifest: {
        id: FLOWMDM_PROVIDER_ID,
        kind: 'generate',
        name: 'FlowMDM (stub)',
        providerVersion: '0.0.0',
        contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
        reads: ['text'],
        writes: 'motion',
        shape: 'progressive',
        residency: 'perCall',
        determinism: 'sampled',
        statefulness: 'stateless',
        requirements: {},
      },
      load: () => ({
        manifest: { id: FLOWMDM_PROVIDER_ID },
        invoke: (input: { prompt: string, seqLen: number, numSteps: number }, options?: { onProgress?: (p: { percent: number, message?: string }) => void }) => {
          onInvoke?.(input)
          options?.onProgress?.({ percent: 40, message: 'denoising' })
          return (async function* () {
            yield {
              value: {
                features: new Float32Array(input.seqLen * 263),
                seqLen: input.seqLen,
              },
              done: true,
            }
          })()
        },
      }) as never,
    })
  }

  it('queries the provider and exports with the driver-owned pure exporter', async () => {
    let seenInput: { prompt: string, seqLen: number, numSteps: number } | undefined
    registerFlowmdmStub(input => (seenInput = input))

    const logs: string[] = []
    const motion = await generateFlowmdmMotion('Wave Hello', {
      sdkLookup,
      seqLen: 30,
      onLog: m => logs.push(m),
      onProgress: p => logs.push(`progress ${p.percent}`),
    })

    expect(seenInput).toMatchObject({ prompt: 'Wave Hello', seqLen: 30 })
    // numSteps defaults to the pipeline constant; the caller may still override.
    expect(seenInput!.numSteps).toBeGreaterThan(1)
    expect(logs).toContain('De-normalizing HumanML3D motion features...')
    expect(logs).toContain('progress 40')
    expect(motion.name).toBe('wave_hello')
    expect(gltfMagic(motion.buffer)).toBe('glTF')
  })

  it('names the registry as the cause when the provider is absent', async () => {
    await expect(generateFlowmdmMotion('nod', { sdkLookup })).rejects.toThrowError(/No `flowmdm` provider satisfies motion generation/)
  })

  it('generateMotion follows the driver\'s own settings.motion engine choice', async () => {
    registerFlowmdmStub()
    const motion = await generateMotion('nod', {
      sdkLookup,
      store: memoryStore({
        'settings.motion': { engine: 'flowmdm' },
      }),
    })
    expect(motion.name).toBe('nod')
    expect(gltfMagic(motion.buffer)).toBe('glTF')
  })
})
