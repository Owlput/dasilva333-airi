import type { PlatformInstance } from '@proj-airi/platform'
import type { CueChannel, HostPromptService, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { createInferenceSdkDefinition, INFERENCE_SDK_IDENTITY } from '@proj-airi/inference-sdk/inference-api'
import { INFERENCE_PROVIDER_CONTRACT_VERSION, registerProvider, resetProviderRegistry } from '@proj-airi/inference-sdk/provider-contract'
import { generateProceduralMotion } from '@proj-airi/model-driver-vrm/motion'
import { createPlatformInstance } from '@proj-airi/platform'
import {
  createDriverWindowServices,
  createSilentLogger,
  HostWindowKind,
} from '@proj-airi/stage-renderer-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

const DRIVER_ID = 'ai.moeru.airi.test.sdk-lookup'

const VALID_SPEC = {
  name: 'nod_yes',
  duration: 2,
  loop: false,
  tracks: {
    head: [
      { t: 0, r: [0, 0, 0] },
      { t: 0.5, r: [18, 0, 0] },
      { t: 1.2, r: [0, 0, 0] },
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

function registerTextProvider(seen: Array<{ modelId: string, messages: Array<{ content: string }> }>) {
  registerProvider({
    manifest: {
      id: 'web-llm',
      kind: 'generate',
      name: 'WebLLM (lookup integration stub)',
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
      manifest: { id: 'web-llm' },
      loaded: { model: 'stub-text-model' },
      invoke: (input: { modelId: string, messages: Array<{ content: string }> }) => {
        seen.push(structuredClone(input))
        return (async function* () {
          yield { value: JSON.stringify(VALID_SPEC), done: true }
        })()
      },
    }) as never,
  })
}

function servicesFor(platform: PlatformInstance) {
  const cues = { send: vi.fn(), subscribe: vi.fn() } as unknown as CueChannel
  const prompt = { publish: vi.fn(), onResolution: vi.fn() } as unknown as HostPromptService
  const storage = {
    get: vi.fn(async () => undefined),
    set: vi.fn(async () => {}),
    getBytes: vi.fn(async () => undefined),
    setBytes: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    keys: vi.fn(async () => []),
    watch: vi.fn(() => () => {}),
  } as HostStorageInterface

  return createDriverWindowServices({
    driverId: DRIVER_ID,
    cues,
    storage,
    prompt,
    logger: createSilentLogger(),
    windowKind: HostWindowKind.UNKNOWN,
    sdkLookup: { lookupSdk: platform.lookupSdk },
  })
}

async function startPlatform(sdks: Parameters<typeof createPlatformInstance>[0]['sdks']) {
  const platform = createPlatformInstance({
    platformId: 'ai.moeru.airi.test.sdk-lookup',
    instanceId: 'window',
    sdks,
  })
  await platform.start()
  return platform
}

afterEach(() => {
  resetProviderRegistry()
})

describe('platform SDK lookup integration', () => {
  it('passes a platform-contributed inference handle through HostServices into VRM motion generation', async () => {
    const seen: Array<{ modelId: string, messages: Array<{ content: string }> }> = []
    registerTextProvider(seen)
    const platform = await startPlatform([createInferenceSdkDefinition()])

    try {
      const services = servicesFor(platform)
      expect(services.sdkLookup?.lookupSdk(INFERENCE_SDK_IDENTITY)).toBeDefined()

      const motion = await generateProceduralMotion('nod yes', { sdkLookup: services.sdkLookup })

      expect(motion.name).toBe('nod_yes')
      expect(gltfMagic(motion.buffer)).toBe('glTF')
      expect(seen).toHaveLength(1)
      expect(seen[0].modelId).toBe('stub-text-model')
    }
    finally {
      await platform.stop()
    }
  })

  it('degrades without throwing at activation when the platform has no inference SDK', async () => {
    const platform = await startPlatform([])

    try {
      const services = servicesFor(platform)
      expect(services.sdkLookup?.lookupSdk(INFERENCE_SDK_IDENTITY)).toBeUndefined()
      await expect(generateProceduralMotion('nod', { sdkLookup: services.sdkLookup }))
        .rejects
        .toThrowError(/inference SDK is unavailable/)
    }
    finally {
      await platform.stop()
    }
  })

  it('degrades after the platform withdraws the inference handle on stop', async () => {
    registerTextProvider([])
    const platform = await startPlatform([createInferenceSdkDefinition()])

    try {
      const services = servicesFor(platform)
      await platform.stopSdk(INFERENCE_SDK_IDENTITY)

      expect(services.sdkLookup?.lookupSdk(INFERENCE_SDK_IDENTITY)).toBeUndefined()
      await expect(generateProceduralMotion('nod', { sdkLookup: services.sdkLookup }))
        .rejects
        .toThrowError(/inference SDK is unavailable/)
    }
    finally {
      await platform.stop()
    }
  })
})
