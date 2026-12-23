/**
 * The inference stack, composed.
 *
 * The unit suites each stub their neighbours: `gpu-worker-host.test.ts` replaces
 * the coordinator module wholesale, `gpu-resource-coordinator.test.ts` never
 * sees a host, and `gpu-executor.test.ts` only knows its own queue. Nobody was
 * testing the seams — that a host's `allocate` is the booking the ledger later
 * reclaims, that a critical-pressure eviction actually reaches a provider's
 * `unload`, that a crash frees the shared slot instead of stalling every other
 * model behind it.
 *
 * So here the three layers are real and everything below them is a fake:
 * `createGPUResourceCoordinator` (with a 2 GB card, so the budget is arithmetic
 * rather than infinite), `createGpuExecutor`, `createGpuWorkerHost`, a fake
 * `Worker` that only has to dispatch an `'error'` event, and a scripted provider
 * standing in for the worker runtime. The provider speaks the shape the host
 * binds, not the Eventa wire itself — binding the contract is the adapter's
 * job (see `plugins/inference-kokoro/src/kokoro/client.test.ts`), and the host deliberately
 * does not do it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_RESTARTS, RESTART_DELAY_MS } from './constants'
import { createGpuExecutor, GPU_PRIORITY } from './gpu-executor'
import { createGPUResourceCoordinator } from './gpu-resource-coordinator'
import { createGpuWorkerHost } from './gpu-worker-host'

const MB = 1024 * 1024
const CARD_BYTES = 2048 * MB

/**
 * The singletons the host reads at call time. `vi.hoisted` because the mock
 * factory below is hoisted above the imports, and these holders have to exist
 * before it — the factory itself only closes over them, reading them per call.
 */
const resources = vi.hoisted(() => {
  const holders: {
    ledger?: ReturnType<typeof createGPUResourceCoordinator>
    gate?: ReturnType<typeof createGpuExecutor>
  } = {}
  return {
    get ledger() {
      return holders.ledger!
    },
    set ledger(value) {
      holders.ledger = value
    },
    get gate() {
      return holders.gate!
    },
    set gate(value) {
      holders.gate = value
    },
  }
})

vi.mock('./coordinator', () => ({
  getGPUCoordinator: () => resources.ledger,
  getGpuExecutor: () => resources.gate,
  MODEL_VRAM_ESTIMATES: {},
}))

/** A Worker that carries no transport: the host only wires `'error'` and calls `terminate`. */
class FakeWorker {
  static instances: FakeWorker[] = []

  listeners = new Map<string, Set<(event: unknown) => void>>()
  onerror = null
  onmessage = null
  onmessageerror = null
  postMessage = vi.fn()
  dispatchEvent = vi.fn(() => true)
  terminate = vi.fn()

  constructor() {
    FakeWorker.instances.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type))
      this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  /** A real `ErrorEvent` dispatch: what the host's crash guard is wired to. */
  emitError(error: unknown): void {
    for (const listener of this.listeners.get('error') ?? [])
      listener({ error })
  }
}

interface ScriptedProvider {
  loadCalls: unknown[]
  generateCalls: string[]
  unloadCalls: number
  load: (request: unknown) => Promise<{ device: string }>
  generate: (text: string) => Promise<string>
  unload: () => Promise<void>
}

function createProvider(name: string, options: { failGenerateWith?: Error } = {}): ScriptedProvider {
  const provider: ScriptedProvider = {
    loadCalls: [],
    generateCalls: [],
    unloadCalls: 0,
    async load(request) {
      provider.loadCalls.push(request)
      return { device: 'webgpu' }
    },
    async generate(text) {
      provider.generateCalls.push(text)
      if (options.failGenerateWith)
        throw options.failGenerateWith
      return `${name}:${text}`
    },
    async unload() {
      provider.unloadCalls += 1
    },
  }
  return provider
}

const hosts: Array<ReturnType<typeof createGpuWorkerHost<ScriptedProvider>>> = []

function makeHost(
  modelId: string,
  provider: ScriptedProvider,
  options: { inactivityTtlMs?: number | null } = {},
) {
  const host = createGpuWorkerHost<ScriptedProvider>({
    modelId,
    createWorker: () => new FakeWorker(),
    createRpc: () => provider,
    inactivityTtlMs: options.inactivityTtlMs ?? null,
  })
  hosts.push(host)
  return host
}

describe('inference stack', () => {
  beforeEach(() => {
    resources.ledger = createGPUResourceCoordinator(CARD_BYTES)
    resources.gate = createGpuExecutor()
    FakeWorker.instances.length = 0
    hosts.length = 0
  })

  afterEach(() => {
    for (const host of hosts)
      host.terminate()
    vi.useRealTimers()
  })

  describe('provider lifecycle over the real ledger', () => {
    it('books VRAM on load, keeps the booking while generating, and gives it back on unload', async () => {
      const provider = createProvider('kokoro')
      const host = makeHost('kokoro-82m', provider)

      host.ensure()
      host.setPhase('loading')
      host.allocate('kokoro-82m', 330 * MB)

      expect(resources.ledger.getUsage()).toMatchObject({
        allocated: 330 * MB,
        models: ['kokoro-82m'],
      })

      host.setPhase('ready')
      const spoken = await host.runOnGpu(
        'kokoro-82m',
        GPU_PRIORITY.TTS_GENERATE,
        undefined,
        ({ slot }) => {
          // Work handed to the caller is the gate's own slot, not a stub.
          expect(typeof slot.yield).toBe('function')
          return provider.generate('hello')
        },
      )

      expect(spoken).toBe('kokoro:hello')
      expect(resources.ledger.getUsage().allocated).toBe(330 * MB)

      const unloaded = await host.unloadWorker()

      expect(unloaded).toBe(true)
      expect(provider.unloadCalls).toBe(1)
      expect(resources.ledger.getUsage()).toMatchObject({ allocated: 0, models: [] })
      expect(host.phase).toBe('idle')
      // Retention, not teardown: the next operation rehydrates from cache.
      expect(FakeWorker.instances).toHaveLength(1)
    })

    it('reclaims the booking when the inactivity timer expires, keeping the worker and manifest', async () => {
      vi.useFakeTimers()
      const provider = createProvider('whisper')
      const host = makeHost('whisper-large-v3-turbo', provider, { inactivityTtlMs: 1000 })

      host.ensure()
      host.setPhase('ready')
      host.allocate('whisper-large-v3-turbo', 800 * MB)
      host.setLoadManifest({ quantization: 'q4', device: 'webgpu' })

      // A real load runs through the host, which is what arms the countdown.
      await host.runExclusive(async () => provider.load({ device: 'webgpu' }))
      expect(resources.ledger.getUsage().allocated).toBe(800 * MB)

      await vi.advanceTimersByTimeAsync(1000)

      expect(provider.unloadCalls).toBe(1)
      expect(resources.ledger.getUsage().allocated).toBe(0)
      expect(host.phase).toBe('idle')
      expect(host.lastLoadManifest).toEqual({ quantization: 'q4', device: 'webgpu' })
      expect(FakeWorker.instances).toHaveLength(1)
    })
  })

  describe('pressure', () => {
    it('evicts the least-recently-used idle provider when a new load crosses critical pressure', async () => {
      vi.useFakeTimers()

      const olderProvider = createProvider('kokoro')
      const older = makeHost('kokoro-82m', olderProvider)
      older.ensure()
      older.setPhase('ready')
      older.allocate('kokoro-82m', 400 * MB)

      // Distinct `lastUsedAt` per booking: the ledger orders eviction by it.
      await vi.advanceTimersByTimeAsync(1000)

      const middleProvider = createProvider('whisper')
      const middle = makeHost('whisper-large-v3-turbo', middleProvider)
      middle.ensure()
      middle.setPhase('ready')
      middle.allocate('whisper-large-v3-turbo', 400 * MB)

      await vi.advanceTimersByTimeAsync(1000)

      // 800 MB + 700 MB overshoots the 1.43 GB budget at the 0.95 threshold.
      const newestProvider = createProvider('web-llm')
      const newest = makeHost('web-llm', newestProvider)
      newest.ensure()
      newest.setPhase('loading')
      newest.allocate('web-llm', 700 * MB)

      // The eviction calls the host's unload handler, which settles a microtask later.
      await vi.advanceTimersByTimeAsync(0)

      expect(olderProvider.unloadCalls).toBe(1)
      expect(older.phase).toBe('idle')
      // Only the victim was reclaimed: the busy loads keep their booking.
      expect(resources.ledger.getUsage().models).toEqual(['whisper-large-v3-turbo', 'web-llm'])
      expect(middleProvider.unloadCalls).toBe(0)
      expect(newestProvider.unloadCalls).toBe(0)
    })
  })

  describe('failure containment', () => {
    it('trips the OOM breaker, stops restarting, and leaves the gate available to another model', async () => {
      vi.useFakeTimers()
      const provider = createProvider('web-llm', {
        failGenerateWith: Object.assign(new Error('GPUOutOfMemoryError'), { name: 'GPUOutOfMemoryError' }),
      })
      const host = makeHost('web-llm', provider)

      host.ensure()
      host.setPhase('ready')

      // The adapter's shape: the provider rejects, the adapter routes it to the host.
      const failure = await host
        .runOnGpu('web-llm', GPU_PRIORITY.LLM_GENERATE, undefined, () => provider.generate('explain'))
        .then(() => null, (error: unknown) => error)

      expect(failure).toBeInstanceOf(Error)
      host.handleWorkerError(failure as Error)

      expect(host.isOom).toBe(true)
      expect(host.phase).toBe('error')

      const spawned = FakeWorker.instances.length
      await vi.advanceTimersByTimeAsync(RESTART_DELAY_MS * (MAX_RESTARTS + 2))
      expect(FakeWorker.instances).toHaveLength(spawned)

      // The breaker short-circuits before touching a dead provider.
      await expect(
        host.runOnGpu('web-llm', GPU_PRIORITY.LLM_GENERATE, undefined, () => provider.generate('again')),
      ).rejects.toThrow(/circuit breaker/)
      expect(provider.generateCalls).toEqual(['explain'])

      // The shared slot is free: a different model still runs.
      const otherProvider = createProvider('kokoro')
      const other = makeHost('kokoro-82m', otherProvider)
      other.ensure()
      await expect(
        other.runOnGpu('kokoro-82m', GPU_PRIORITY.TTS_GENERATE, undefined, () => otherProvider.generate('hi')),
      ).resolves.toBe('kokoro:hi')

      host.reset()
      expect(host.isOom).toBe(false)
    })

    it('promotes to wasm after repeated device loss and frees the slot the crash was holding', async () => {
      vi.useFakeTimers()
      const provider = createProvider('kokoro')
      const host = makeHost('kokoro-82m', provider)

      host.ensure()

      // An operation that only settles when the crash guard aborts it — the
      // situation a wedged slot would hold forever without the crash signal.
      const inFlight = host.runOnGpu('kokoro-82m', GPU_PRIORITY.TTS_GENERATE, undefined, ({ crashSignal }) => {
        return new Promise<string>((_resolve, reject) => {
          crashSignal.addEventListener('abort', () => reject(new Error('worker died mid-op')))
        })
      })

      FakeWorker.instances.at(-1)!.emitError(new Error('WebGPU device lost'))

      await expect(inFlight).rejects.toThrow('worker died mid-op')
      expect(host.phase).toBe('error')
      expect(host.deviceLossCount).toBe(1)

      // The slot was released by the abort, so another provider runs immediately.
      const otherProvider = createProvider('whisper')
      const other = makeHost('whisper-large-v3-turbo', otherProvider)
      other.ensure()
      await expect(
        other.runOnGpu('whisper-large-v3-turbo', GPU_PRIORITY.STT_TRANSCRIBE, undefined, () => otherProvider.generate('hi')),
      ).resolves.toBe('whisper:hi')

      // Second distinct loss: telemetry crosses the promotion threshold.
      await vi.advanceTimersByTimeAsync(RESTART_DELAY_MS)
      expect(host.phase).toBe('idle')
      host.ensure()
      FakeWorker.instances.at(-1)!.emitError(new Error('WebGPU device lost'))

      expect(host.deviceLossCount).toBe(2)
      expect(host.promoteDevice('webgpu')).toBe('wasm')
      expect(resources.ledger.getDeviceLossMetrics().totalCount).toBe(2)
      expect(resources.ledger.getDeviceLossMetrics().byModel['kokoro-82m']).toBe(2)
    })
  })

  describe('arbitration', () => {
    it('runs a queued TTS generate before a queued LLM load', async () => {
      const order: string[] = []

      const llmProvider = createProvider('web-llm')
      const llm = makeHost('web-llm', llmProvider)
      llm.ensure()

      const ttsProvider = createProvider('kokoro')
      const tts = makeHost('kokoro-82m', ttsProvider)
      tts.ensure()

      // Hold the single GPU slot so both units below queue behind it.
      let releaseHold!: () => void
      const held = new Promise<void>((resolve) => {
        releaseHold = resolve
      })
      const holder = llm.runOnGpu('web-llm', 0, undefined, () => held)

      await new Promise(resolve => setTimeout(resolve, 0))

      const llmLoad = llm.runOnGpu('web-llm', GPU_PRIORITY.LLM_LOAD, undefined, async () => {
        order.push('llm:load')
        await llmProvider.load({ device: 'webgpu' })
      })
      const ttsGenerate = tts.runOnGpu('kokoro-82m', GPU_PRIORITY.TTS_GENERATE, undefined, async () => {
        order.push('tts:generate')
        await ttsProvider.generate('hi')
      })

      await new Promise(resolve => setTimeout(resolve, 0))
      releaseHold()
      await Promise.all([holder, llmLoad, ttsGenerate])

      // Priority decides, not which host asked first.
      expect(order).toEqual(['tts:generate', 'llm:load'])
    })
  })
})
