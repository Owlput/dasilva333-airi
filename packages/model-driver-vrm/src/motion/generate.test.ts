import type { HostSharedValueInterface, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import type { VRMStore } from '../settings'

import {
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  registerProvider,
  resetProviderRegistry,
} from '@proj-airi/inference-sdk/provider-contract'
import { resetProviderPluginServices, setProviderPluginService } from '@proj-airi/inference-sdk/provider-plugin'
import { afterEach, describe, expect, it } from 'vitest'

import { FLOWMDM_PROVIDER_ID, generateFlowmdmMotion, generateMotion, generateProceduralMotion } from './generate'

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
    const motion = await generateProceduralMotion('nod')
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
    await expect(generateProceduralMotion('nod')).rejects.toThrowError(/after 3 attempts/)
    expect(seen).toHaveLength(3)
  })

  it('surfaces a transport failure rather than retrying around it', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      () => {
        throw new Error('engine offline')
      },
    ], seen)
    await expect(generateProceduralMotion('nod')).rejects.toThrowError('engine offline')
  })

  it('asks whichever registered engine the caller names', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('other-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen)
    const motion = await generateProceduralMotion('nod', { engineId: 'other-llm' })
    expect(gltfMagic(motion.buffer)).toBe('glTF')
    expect(seen[0].modelId).toBe('stub-text-model')
  })

  it('names the registry as the cause when no engine answers', async () => {
    await expect(generateProceduralMotion('nod')).rejects.toThrowError(/No `web-llm` provider is registered in the inference provider registry/)
  })

  it('reports a provider that has no model loaded as an error', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen, null)
    await expect(generateProceduralMotion('nod')).rejects.toThrowError(/no model loaded yet/)
    expect(seen).toHaveLength(0)
  })

  it('generateMotion reads its engine from the driver\'s own settings.motion (default: procedural)', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextEngine('web-llm', [
      JSON.stringify(VALID_SPEC),
    ], seen)
    const motion = await generateMotion('nod yes', {
      store: memoryStore(),
    })
    expect(gltfMagic(motion.buffer)).toBe('glTF')
    expect(seen).toHaveLength(1)
  })
})

describe('generateFlowmdmMotion (registry + plugin-service bag, no app imports)', () => {
  afterEach(() => {
    resetProviderRegistry()
    resetProviderPluginServices()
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
        shape: 'unary',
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
                features: new Float32Array([1, 2, 3, 4]),
                seqLen: input.seqLen,
              },
              done: true,
            }
          })()
        },
      }) as never,
    })
  }

  it('resolves the engine from the SDK registry and exports through the installed service', async () => {
    let seenInput: { prompt: string, seqLen: number, numSteps: number } | undefined
    registerFlowmdmStub(input => (seenInput = input))
    const exporterCalls: Array<{ features: Float32Array, seqLen?: number, logged: string[] }> = []
    setProviderPluginService('exportMotionToVRMA', (features: Float32Array, seqLen?: number, onLog?: (m: string) => void) => {
      onLog?.('exporting')
      exporterCalls.push({ features, seqLen, logged: [] })
      return new Uint8Array([0x67, 0x6C, 0x54, 0x46, 1, 0, 0, 0])
    })

    const logs: string[] = []
    const motion = await generateFlowmdmMotion('Wave Hello', {
      seqLen: 30,
      onLog: m => logs.push(m),
      onProgress: p => logs.push(`progress ${p.percent}`),
    })

    expect(seenInput).toMatchObject({ prompt: 'Wave Hello', seqLen: 30 })
    // numSteps defaults to the pipeline constant; the caller may still override.
    expect(seenInput!.numSteps).toBeGreaterThan(1)
    expect(exporterCalls).toHaveLength(1)
    expect(exporterCalls[0].features).toHaveLength(4)
    expect(exporterCalls[0].seqLen).toBe(30)
    expect(logs).toContain('exporting')
    expect(logs).toContain('progress 40')
    expect(motion.name).toBe('wave_hello')
    expect(gltfMagic(motion.buffer)).toBe('glTF')
  })

  it('names the registry as the cause when the provider is absent', async () => {
    await expect(generateFlowmdmMotion('nod', {})).rejects.toThrowError(/No `flowmdm` provider is registered in the inference provider registry/)
  })

  it('refuses through the SDK require when no plugin installed the exporter', async () => {
    registerFlowmdmStub()
    await expect(generateFlowmdmMotion('nod', {})).rejects.toThrowError('exportMotionToVRMA')
  })

  it('generateMotion follows the driver\'s own settings.motion engine choice', async () => {
    registerFlowmdmStub()
    setProviderPluginService('exportMotionToVRMA', () => new Uint8Array([0x67, 0x6C, 0x54, 0x46]))
    const motion = await generateMotion('nod', {
      store: memoryStore({
        'settings.motion': { engine: 'flowmdm' },
      }),
    })
    expect(motion.name).toBe('nod')
    expect(gltfMagic(motion.buffer)).toBe('glTF')
  })
})
