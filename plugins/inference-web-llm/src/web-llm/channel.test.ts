import type { GenerateEvent } from '@proj-airi/inference-sdk/engine-contract'

import { drainGenerate } from '@proj-airi/inference-sdk/engine-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSingleOwnerWebLlmEngine, isMainWindow } from './channel'

// Leader election reads `window.location.hash`, so stand in a `window` object
// under the Node test environment (the app's own vitest setup does the same).
if (typeof window === 'undefined')
  (globalThis as any).window = globalThis

// Mock the local engine the leader hosts.
const mockActivate = vi.fn(async (options?: any) => {
  options?.onProgress?.({ phase: 'download', percent: 50, message: 'Downloading...' })
  options?.onProgress?.({ phase: 'download', percent: 100, message: 'Loaded' })
  if (options?.model === 'missing')
    return { ok: false, error: { code: 'LOAD_FAILED', message: 'no such model', recoverable: false } }
  return { ok: true, value: { model: options?.model } }
})
const mockTerminate = vi.fn()

let mockState = 'idle'
let mockLoaded: { model: string, custom: boolean } | null = null

vi.mock('./client', () => ({
  WEB_LLM_ENGINE_MANIFEST: { id: 'web-llm', kind: 'generate' },
  createWebLlmEngine: () => ({
    manifest: { id: 'web-llm', kind: 'generate' },
    activate: async (options?: any) => {
      mockState = 'loading'
      const result = await mockActivate(options)
      mockState = result.ok ? 'ready' : 'error'
      if (result.ok)
        mockLoaded = { model: options?.model ?? '', custom: !!options?.modelUrl }
      return result
    },
    async* generate() {
      mockState = 'running'
      yield { type: 'delta', text: 'Hello' }
      yield { type: 'delta', text: ' world' }
      mockState = 'ready'
      yield { type: 'result', value: 'Hello world' }
    },
    terminate: () => {
      mockState = 'terminated'
      mockTerminate()
    },
    get loaded() { return mockLoaded },
    get state() { return mockState },
    get deviceLossCount() { return 0 },
  }),
}))

/** Drain a stream of generation events into the deltas a chat consumer renders. */
async function collect(stream: AsyncIterable<GenerateEvent<string>>) {
  const deltas: string[] = []
  for await (const event of stream) {
    if (event.type === 'delta')
      deltas.push(event.text)
  }
  return deltas
}

describe('isMainWindow', () => {
  const originalLocation = window.location

  afterEach(() => {
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true })
  })

  it('detects main window for root and empty hash', () => {
    Object.defineProperty(window, 'location', {
      value: { hash: '' },
      writable: true,
    })
    expect(isMainWindow()).toBe(true)

    Object.defineProperty(window, 'location', {
      value: { hash: '#/' },
      writable: true,
    })
    expect(isMainWindow()).toBe(true)

    Object.defineProperty(window, 'location', {
      value: { hash: '#' },
      writable: true,
    })
    expect(isMainWindow()).toBe(true)
  })

  it('detects secondary windows for #/chat and other routes', () => {
    Object.defineProperty(window, 'location', {
      value: { hash: '#/chat' },
      writable: true,
    })
    expect(isMainWindow()).toBe(false)

    Object.defineProperty(window, 'location', {
      value: { hash: '#/actor' },
      writable: true,
    })
    expect(isMainWindow()).toBe(false)
  })
})

describe('singleOwnerWebLlmEngine (Leader / Client coordination)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState = 'idle'
    mockLoaded = null
  })

  it('leader activates and generates on its own engine directly', async () => {
    const leader = await createSingleOwnerWebLlmEngine({ forceLeader: true })
    expect(leader.state).toBe('idle')

    const progressLogs: number[] = []
    const activated = await leader.activate({
      model: 'test-qwen',
      onProgress: p => progressLogs.push(p.percent),
    })

    expect(mockActivate).toHaveBeenCalledWith(expect.objectContaining({ model: 'test-qwen' }))
    expect(progressLogs).toEqual([50, 100])
    expect(activated).toEqual({ ok: true, value: { model: 'test-qwen' } })
    expect(leader.state).toBe('ready')
    expect(leader.loaded).toEqual({ model: 'test-qwen', custom: false })

    expect(await collect(leader.generate({ modelId: 'test-qwen', messages: [] }))).toEqual(['Hello', ' world'])
    expect(mockState).toBe('ready')

    leader.terminate()
    expect(mockTerminate).toHaveBeenCalled()
  })

  it('client window proxies activation and generation to the leader across BroadcastChannel', async () => {
    // 1. Start leader
    const leader = await createSingleOwnerWebLlmEngine({ forceLeader: true })

    // 2. Start client in secondary window
    Object.defineProperty(window, 'location', {
      value: { hash: '#/chat' },
      writable: true,
    })

    const client = await createSingleOwnerWebLlmEngine()
    expect(client).toBeDefined()

    // 3. Client activates through the leader
    const clientProgress: number[] = []
    const activated = await client.activate({
      model: 'qwen-proxy',
      onProgress: p => clientProgress.push(p.percent),
    })

    expect(mockActivate).toHaveBeenCalledWith(expect.objectContaining({ model: 'qwen-proxy' }))
    expect(clientProgress).toEqual([50, 100])
    expect(activated).toEqual({ ok: true, value: { model: 'qwen-proxy' } })
    expect(client.state).toBe('ready')
    expect(client.loaded).toEqual({ model: 'qwen-proxy', custom: false })

    // 4. Client streams deltas the leader decoded
    expect(await collect(client.generate({ modelId: 'qwen-proxy', messages: [] }))).toEqual(['Hello', ' world'])

    // 5. The leader's failure code survives the channel rather than being
    //    re-classified by message on the client side.
    const refused = await client.activate({ model: 'missing' })
    expect(refused).toEqual({ ok: false, error: { code: 'LOAD_FAILED', message: 'no such model', recoverable: false } })

    client.terminate()
    leader.terminate()
  })

  it('a follower reports the leader stream as one terminal result when drained', async () => {
    const leader = await createSingleOwnerWebLlmEngine({ forceLeader: true })
    Object.defineProperty(window, 'location', {
      value: { hash: '#/chat' },
      writable: true,
    })
    const client = await createSingleOwnerWebLlmEngine()

    expect(await drainGenerate(client.generate({ modelId: 'qwen-proxy', messages: [] }))).toEqual({
      ok: true,
      value: 'Hello world',
    })

    client.terminate()
    leader.terminate()
  })
})
