import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'

import type { AppleCoreAIBridge } from './bridge'
import type { TokenStreamEvent } from './native-ai/definitions'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAppleCoreAIBridge } from './bridge'
import {
  APPLE_CORE_AI_PROVIDER_MANIFEST,
  createAppleCoreAIProvider,
  resetAppleCoreAIProvider,
} from './engine'

function bridgeWith(overrides: Partial<AppleCoreAIBridge> = {}): AppleCoreAIBridge {
  return {
    isNative: () => true,
    isModelCached: async () => true,
    ensureModelReady: vi.fn(async () => ({})),
    generateStream: vi.fn(async (_options, onToken) => {
      onToken({ requestId: 'req', token: 'Hello', isFinished: true, finishReason: 'stop' })
      return { stop: vi.fn(async () => {}) }
    }),
    ...overrides,
  }
}

beforeEach(() => {
  configureAppleCoreAIBridge(null)
  resetAppleCoreAIProvider()
})

describe('appleCoreAIProvider', () => {
  it('declares a normal local generate engine with no WebGPU requirement', () => {
    expect(APPLE_CORE_AI_PROVIDER_MANIFEST).toMatchObject({
      id: 'apple-core-ai',
      kind: 'generate',
      reads: ['text'],
      writes: 'text',
      shape: 'streaming',
      residency: 'resident',
      determinism: 'sampled',
      statefulness: 'stateless',
    })
    expect(APPLE_CORE_AI_PROVIDER_MANIFEST.requirements.webgpu).not.toBe(true)
  })

  it('activates through the native bridge and forwards download progress', async () => {
    const ensureModelReady = vi.fn(async (_options: unknown, onProgress?: (event: any) => void) => {
      onProgress?.({
        modelId: 'model-a',
        bytesWritten: 50,
        totalBytes: 100,
        percentage: 50,
        isCompleted: false,
      })
      return {}
    })
    configureAppleCoreAIBridge(bridgeWith({ ensureModelReady }))

    const provider = createAppleCoreAIProvider()
    const progress: ProgressPayload[] = []
    const result = await provider.activate({
      profileId: 'default',
      model: 'model-a',
      onProgress: event => progress.push(event),
    })

    expect(result).toEqual({ ok: true, value: { model: 'model-a' } })
    expect(ensureModelReady).toHaveBeenCalledWith(
      { modelId: 'model-a', computeUnits: undefined },
      expect.any(Function),
    )
    expect(progress[0]).toMatchObject({
      phase: 'download',
      percent: 50,
      loaded: 50,
      total: 100,
      file: 'model-a',
    })
    expect(provider.state).toBe('ready')
    expect(provider.loaded).toEqual({ model: 'model-a' })
  })

  it('reports a cancelled activation as a CANCELLED contract failure', async () => {
    let release!: () => void
    const ensureModelReady = vi.fn(() => new Promise<unknown>((resolve) => {
      release = () => resolve({})
    }))
    configureAppleCoreAIBridge(bridgeWith({ ensureModelReady }))

    const controller = new AbortController()
    const provider = createAppleCoreAIProvider()
    const pending = provider.activate({ profileId: 'default', signal: controller.signal })
    await vi.waitFor(() => expect(ensureModelReady).toHaveBeenCalled())

    controller.abort()
    release()

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', behavior: 'cancel' },
    })
    expect(provider.state).toBe('error')
  })

  it('passes computeUnits through and re-activates when they change', async () => {
    const ensureModelReady = vi.fn(async () => ({}))
    configureAppleCoreAIBridge(bridgeWith({ ensureModelReady }))

    const provider = createAppleCoreAIProvider()
    await provider.activate({ profileId: 'default', model: 'model-a', computeUnits: 'cpuOnly' })
    expect(ensureModelReady).toHaveBeenLastCalledWith(
      { modelId: 'model-a', computeUnits: 'cpuOnly' },
      expect.any(Function),
    )

    await provider.activate({ profileId: 'default', model: 'model-a', computeUnits: 'cpuOnly' })
    expect(ensureModelReady).toHaveBeenCalledTimes(1)

    await provider.activate({ profileId: 'default', model: 'model-a', computeUnits: 'all' })
    expect(ensureModelReady).toHaveBeenCalledTimes(2)
  })

  it('streams native tokens as SDK deltas followed by the joined result', async () => {
    const generateStream = vi.fn(async (_options: unknown, onToken: (event: TokenStreamEvent) => void) => {
      onToken({ requestId: 'req', token: 'Hello', isFinished: false })
      onToken({ requestId: 'req', token: ' world', isFinished: true, finishReason: 'stop' })
      return { stop: vi.fn(async () => {}) }
    })
    configureAppleCoreAIBridge(bridgeWith({ generateStream }))

    const provider = createAppleCoreAIProvider()
    const chunks: string[] = []
    let result = ''

    for await (const item of provider.invoke({ prompt: 'hi' }, { profileId: 'default' })) {
      if (item.done)
        result = item.value
      else
        chunks.push(item.value)
    }

    expect(chunks).toEqual(['Hello', ' world'])
    expect(result).toBe('Hello world')
    expect(provider.state).toBe('ready')
  })

  it('stops the native stream when the consumer breaks', async () => {
    let emit!: (event: TokenStreamEvent) => void
    const stop = vi.fn(async () => {})
    configureAppleCoreAIBridge(bridgeWith({
      generateStream: vi.fn(async (_options, onToken) => {
        emit = onToken
        return { stop }
      }),
    }))

    const provider = createAppleCoreAIProvider()
    const iterator = provider.invoke({ prompt: 'hi' }, { profileId: 'default' })[Symbol.asyncIterator]()
    const first = iterator.next()
    await vi.waitFor(() => expect(emit).toBeDefined())

    emit({ requestId: 'req', token: 'first', isFinished: false })
    await expect(first).resolves.toMatchObject({ value: { value: 'first', done: false }, done: false })
    await iterator.return?.()

    expect(stop).toHaveBeenCalledTimes(1)
    expect(provider.state).toBe('ready')
  })

  it('stops the native stream and cancels when the invoke signal aborts', async () => {
    let emit!: (event: TokenStreamEvent) => void
    const stop = vi.fn(async () => {})
    configureAppleCoreAIBridge(bridgeWith({
      generateStream: vi.fn(async (_options, onToken) => {
        emit = onToken
        return { stop }
      }),
    }))

    const controller = new AbortController()
    const provider = createAppleCoreAIProvider()
    const iterator = provider.invoke(
      { prompt: 'hi' },
      { profileId: 'default', signal: controller.signal },
    )[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.waitFor(() => expect(emit).toBeDefined())

    controller.abort()

    await expect(next).rejects.toMatchObject({ name: 'AbortError', code: 'CANCELLED' })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(provider.state).toBe('ready')
  })

  it('degrades to an unavailable state and empty result without a native bridge', async () => {
    const provider = createAppleCoreAIProvider()
    expect(provider.state).toBe('unavailable')

    const activation = await provider.activate({ profileId: 'default' })
    expect(activation).toEqual({ ok: true, value: {} })
    expect(provider.state).toBe('unavailable')

    const items = []
    for await (const item of provider.invoke({ prompt: 'hi' }, { profileId: 'default' }))
      items.push(item)

    expect(items).toEqual([{ value: '', done: true }])
    expect(provider.state).toBe('unavailable')
  })

  it('degrades without touching a bridge that reports non-native', async () => {
    const ensureModelReady = vi.fn(async () => ({}))
    const generateStream = vi.fn(async () => ({ stop: vi.fn(async () => {}) }))
    configureAppleCoreAIBridge(bridgeWith({
      isNative: () => false,
      ensureModelReady,
      generateStream,
    }))

    const provider = createAppleCoreAIProvider()
    expect(provider.state).toBe('unavailable')
    await expect(provider.activate({ profileId: 'default' })).resolves.toEqual({ ok: true, value: {} })

    const items = []
    for await (const item of provider.invoke({ prompt: 'hi' }, { profileId: 'default' }))
      items.push(item)

    expect(items).toEqual([{ value: '', done: true }])
    expect(ensureModelReady).not.toHaveBeenCalled()
    expect(generateStream).not.toHaveBeenCalled()
  })
})
