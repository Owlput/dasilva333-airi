import type { KokoroGenerateChunk, LoadStreamItem } from '@proj-airi/inference-sdk/contract'

import { defineStreamInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { MAX_RESTARTS, RESTART_DELAY_MS, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { consumeLoadStream, kokoroGenerateEvent, kokoroLoadEvent } from '@proj-airi/inference-sdk/contract'
import { InferenceAbortError } from '@proj-airi/inference-sdk/protocol'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav } from '@proj-airi/inference-sdk/provider-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock Worker globally since it's not available in Node. Eventa's webworkers
// main adapter (`createContext(worker)`) drives the worker through the
// `onmessage`/`onerror`/`onmessageerror` properties and `postMessage`, while
// the adapter attaches its own `addEventListener('error', …)` for device-loss
// resilience — so the mock supports both.
class MockWorker {
  static instances: MockWorker[] = []
  /**
   * Optional hook fired on construction. Lets a test attach a worker-side Eventa
   * context (see `bridgeWorker`) so a full load + streaming generate round-trip
   * runs in-process without a real Web Worker. Cleared between describes.
   */
  static onCreate: ((worker: MockWorker) => void) | null = null

  onmessage: ((event: any) => void) | null = null
  onerror: ((event: any) => void) | null = null
  onmessageerror: ((event: any) => void) | null = null

  listeners = new Map<string, Set<(event: any) => void>>()
  addEventListener = vi.fn((type: string, listener: (event: any) => void) => {
    if (!this.listeners.has(type))
      this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  })

  removeEventListener = vi.fn((type: string, listener: (event: any) => void) => {
    this.listeners.get(type)?.delete(listener)
  })

  postMessage = vi.fn()
  terminate = vi.fn()

  constructor() {
    MockWorker.instances.push(this)
    MockWorker.onCreate?.(this)
  }

  /** Simulate a fatal worker 'error' event (e.g. WebGPU device loss). */
  emitError(error: unknown): void {
    for (const listener of this.listeners.get('error') ?? [])
      listener({ error })
  }

  /**
   * Simulate a real fatal worker ErrorEvent dispatch, which fires BOTH the
   * `onerror` property (set by Eventa's createContext, which rejects in-flight
   * invokes) and every `addEventListener('error', …)` handler (the provider's
   * native device-loss listener). Used to reproduce the double-handling path.
   */
  emitFatalError(error: unknown): void {
    const event = { error }
    // Eventa registers `onerror` first (in createContext), so it fires first.
    this.onerror?.(event)
    for (const listener of this.listeners.get('error') ?? [])
      listener(event)
  }
}
vi.stubGlobal('Worker', MockWorker)

// Mock dependencies that require browser APIs or Vue
// The provider spawns `new Worker(...)` directly now, so the stubbed global above
// is the worker it gets; the status sinks forward to the app's store in production.
vi.mock('@proj-airi/inference-sdk/runtime', () => ({
  updateInferenceStatus: vi.fn(),
  removeInferenceStatus: vi.fn(),
}))

const recordDeviceLoss = vi.fn()
const runMock = vi.fn((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
vi.mock('@proj-airi/inference-sdk/coordinator', () => ({
  getGPUCoordinator: () => ({
    requestAllocation: vi.fn(() => ({ modelId: 'test', estimatedBytes: 0 })),
    release: vi.fn(),
    touch: vi.fn(),
    recordDeviceLoss,
    registerEvictable: vi.fn(() => () => {}),
    evictModel: vi.fn(() => false),
    evictInactive: vi.fn(() => [] as string[]),
  }),
  getGpuExecutor: () => ({
    run: runMock,
  }),
  MODEL_VRAM_ESTIMATES: {},
}))

vi.mock('@proj-airi/stage-shared', () => ({
  defaultPerfTracer: {
    withMeasure: vi.fn((_cat: string, _name: string, fn: () => unknown) => fn()),
  },
}))

// Keep the contract real, but make `consumeLoadStream` a spy that delegates to
// the real consumer by default. One test overrides it to resolve immediately so
// the provider can reach 'ready' without driving the full Eventa load stream
// protocol — leaving the actual code under test (the convert failure path)
// fully real.
vi.mock('@proj-airi/inference-sdk/contract', async (importActual) => {
  const actual = await importActual<typeof import('@proj-airi/inference-sdk/contract')>()
  return { ...actual, consumeLoadStream: vi.fn(actual.consumeLoadStream) }
})

describe('kokoro provider - singleton recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('should create a provider with idle state', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()
    expect(provider.state).toBe('idle')
  })

  it('should transition to terminated state after calling terminate', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()
    provider.terminate()
    expect(provider.state).toBe('terminated')
  })

  it('should expose state getter correctly across transitions', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    expect(provider.state).toBe('idle')
    provider.terminate()
    expect(provider.state).toBe('terminated')
  })

  it('should declare itself as a convert provider and answer its catalog before any load', async () => {
    const { createKokoroProvider, KOKORO_PROVIDER_MANIFEST } = await import('./client')
    const provider = createKokoroProvider()

    expect(provider.manifest.kind).toBe('convert')
    expect(provider.manifest.reads).toEqual(['text'])
    expect(provider.manifest.writes).toBe('audio')
    // The catalog is pulled rather than declared: a picker can list models and
    // voices without downloading a weight, and a caller that never lists them
    // never pays for the scan.
    const catalog = await provider.catalog()
    expect(catalog.ok).toBe(true)
    expect(catalog.ok && catalog.value.models.length).toBeGreaterThan(0)
    expect(catalog.ok && catalog.value.selections?.some(selection => selection.id === 'af_heart')).toBe(true)
    expect(provider.manifest).toBe(KOKORO_PROVIDER_MANIFEST)
  })

  it('should fail conversion before the model is ready without changing lifecycle state', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    const converting = settle(provider.invoke({ text: 'hello', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

    await expect(converting).rejects.toThrow('Model not loaded. Call activate() first.')
    expect(provider.state).toBe('idle')
  })

  it('should refuse an unknown catalog model instead of loading something arbitrary', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    const result = await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'no-such-model' })

    expect(result).toMatchObject({ ok: false, error: { code: 'LOAD_FAILED' } })
    expect(provider.state).toBe('idle')
  })
})

describe('classifyError phase integration', () => {
  it('should produce LOAD_FAILED for load-phase errors', async () => {
    const { classifyError } = await import('@proj-airi/inference-sdk/protocol')
    expect(classifyError(new Error('shader compilation failed'), 'load')).toBe('LOAD_FAILED')
  })

  it('should produce INFERENCE_FAILED for inference-phase errors', async () => {
    const { classifyError } = await import('@proj-airi/inference-sdk/protocol')
    expect(classifyError(new Error('tensor shape mismatch'), 'inference')).toBe('INFERENCE_FAILED')
  })
})

describe('kokoro provider - device loss resilience', () => {
  beforeEach(() => {
    recordDeviceLoss.mockClear()
    runMock.mockClear()
    runMock.mockImplementation((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
    MockWorker.instances.length = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should start with zero device-loss count and no loaded model', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    expect(provider.deviceLossCount).toBe(0)
    expect(provider.loaded).toBeNull()
  })

  it('should expose loaded and deviceLossCount as readonly getters', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    expect(typeof provider.deviceLossCount).toBe('number')
    expect(provider.loaded).toBeNull()
  })

  it('should resolve a cancelled load as CANCELLED rather than throwing', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()
    const controller = new AbortController()
    controller.abort('cancel preload')

    const result = await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu', signal: controller.signal })

    expect(result).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
  })

  it('should pass the caller abort signal through to the GPU executor', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()
    const controller = new AbortController()

    const loading = provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu', signal: controller.signal })

    await vi.waitFor(() => expect(runMock).toHaveBeenCalled())

    expect(runMock).toHaveBeenCalledWith(
      'kokoro-q4',
      expect.any(Number),
      expect.any(Function),
      { signal: controller.signal },
    )
    const worker = MockWorker.instances.at(-1)!
    // Eventa forwards the load request over the wire; the exact envelope is
    // internal, but a request must have been posted to the worker.
    expect(worker.postMessage).toHaveBeenCalled()

    controller.abort('cancel preload')
    await loading
  })

  it('should classify worker device-loss errors before restarting', async () => {
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    runMock.mockImplementationOnce(() => new Promise(() => {}))
    const loading = provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })

    await vi.waitFor(() => expect(MockWorker.instances.length).toBeGreaterThan(0))

    const worker = MockWorker.instances.at(-1)!
    // Eventa wires worker.onerror → workerErrorEvent → provider.handleWorkerError.
    worker.emitError(new Error('WebGPU device lost while loading'))

    expect(provider.deviceLossCount).toBe(1)
    expect(recordDeviceLoss).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'kokoro-q4',
      reason: 'unknown',
      occurredAt: expect.any(Number),
    }))

    provider.terminate()
    void loading
  })

  // https://github.com/moeru-ai/airi PR review: chatgpt-codex-connector
  it('should handle a single in-flight convert worker crash exactly once (Issue: double handleWorkerError)', async () => {
    // ROOT CAUSE:
    //
    // A fatal worker ErrorEvent during an in-flight streaming convert reaches
    // handleWorkerError twice for the SAME crash:
    //   1. the native 'error' listener (initializeWorker) -> handleWorkerError,
    //      which aborts the in-flight convert via `inflightAbort`.
    //   2. that abort errors the convert stream, whose rejection surfaces in
    //      convert's catch -> handleWorkerError again.
    //
    // handleWorkerError had no idempotency guard, so one device loss advanced
    // deviceLossCount / recordDeviceLoss and scheduled the restart twice,
    // hitting MAX_RESTARTS after half the real failures.
    //
    // We fixed this with a re-entrancy guard so one worker death is handled
    // once; the guard re-arms when a fresh worker is created. (A stream invoke
    // does not reject on a fatal worker error in beta.5 — hence `inflightAbort`
    // is what unblocks the in-flight convert.)
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    // Reach 'ready' without driving the full load stream protocol: resolve the
    // load consumer directly. The convert path below stays fully real.
    vi.mocked(consumeLoadStream).mockResolvedValueOnce({
      device: 'webgpu',
      metadata: { voices: { af_heart: {} } },
    } as any)
    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })
    expect(provider.state).toBe('ready')

    const worker = MockWorker.instances.at(-1)!

    // Start a real streaming convert; the worker never emits a chunk, so the
    // stream is genuinely in flight when the crash arrives.
    const converting = settle(provider.invoke({ text: 'hello', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())

    // Spy installed AFTER the in-flight invoke is posted, so the convert's
    // inactivity timer (createIdleTimeout, armed during setup) is already running
    // and not counted here; the crash reject path uses microtasks, not setTimeout.
    // The counted restart timer is therefore exactly scheduleRestart's, and the
    // no-op impl avoids leaking a real 1s restart.
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as any)

    // Real dispatch fires the native 'error' listener -> handleWorkerError, which
    // aborts the in-flight convert stream; its rejection re-enters
    // handleWorkerError — the scenario that previously double-counted.
    worker.emitFatalError(new Error('WebGPU device lost during generate'))

    await expect(converting).rejects.toBeDefined()

    expect(provider.deviceLossCount).toBe(1)
    expect(recordDeviceLoss).toHaveBeenCalledTimes(1)
    // Exactly one restart scheduled — the idle timer was armed before the spy,
    // and no chunk streamed (so no idle.reset()), leaving scheduleRestart as the
    // only setTimeout the spy observes.
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)

    provider.terminate()
  })

  // Self-review finding (Claude): convert() routed caller cancellation through
  // handleWorkerError, unlike activate which exempts cancellation.
  it('should restore ready and keep the worker alive when an in-flight convert is cancelled (Issue: abort routed to handleWorkerError)', async () => {
    // ROOT CAUSE:
    //
    // convert()'s outer catch routed every non-notReady error through
    // handleWorkerError(), including the InferenceAbortError produced by a caller
    // cancellation:
    //
    //   }).catch((error) => {
    //     if (error === notReadyError) throw error
    //     handleWorkerError(...)   // <- AbortError reached here
    //     throw error
    //   })
    //
    // handleWorkerError tears the worker down (destroyWorker) and schedules a
    // restart, so cancelling one generation unloaded the model (state fell back
    // to 'idle' after the restart) and advanced restartAttempts — even though the
    // worker never failed. activate already exempts cancellation; convert did not.
    //
    // We fixed this by restoring state='ready' on caller-abort (worker + loaded
    // model are intact) and exempting cancellation from the outer catch.
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    // Reach 'ready' without driving the full load stream; the convert path
    // below stays fully real.
    vi.mocked(consumeLoadStream).mockResolvedValueOnce({
      device: 'webgpu',
      metadata: { voices: { af_heart: {} } },
    } as any)
    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })
    expect(provider.state).toBe('ready')

    const worker = MockWorker.instances.at(-1)!
    const controller = new AbortController()

    // Real in-flight unary convert; the worker never answers, so the invoke is
    // genuinely in flight when the caller cancels.
    const converting = settle(provider.invoke({ text: 'hello', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: controller.signal }))
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())

    controller.abort('user cancelled')

    // Cancellation surfaces as a CANCELLED contract failure to the caller ...
    await expect(converting).rejects.toThrow(InferenceAbortError)
    // ... but it is request-level: the worker must NOT be torn down and the model
    // must stay loaded and ready for the next convert().
    expect(worker.terminate).not.toHaveBeenCalled()
    expect(provider.state).toBe('ready')
    // A cancel is not a device loss and must not pollute resilience accounting.
    expect(provider.deviceLossCount).toBe(0)
    expect(recordDeviceLoss).not.toHaveBeenCalled()

    provider.terminate()
  })
})

describe('kokoro provider - restart timer cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    recordDeviceLoss.mockClear()
    runMock.mockClear()
    runMock.mockImplementation((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
    MockWorker.instances.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // Self-review finding (Claude): a pending scheduleRestart timer outlived
  // terminate()/singleton replacement and spawned an orphan worker.
  it('should cancel a pending restart timer on terminate so no orphan worker is created (Issue: leaked restart timer)', async () => {
    // ROOT CAUSE:
    //
    // scheduleRestart() called setTimeout() but discarded the handle, and
    // terminate() never cleared it. After a crash (state='error') the restart
    // timer stayed armed; terminating the provider — or replacing it via
    // getKokoroProvider(), which discards 'error'/'terminated' singletons —
    // dropped the reference while the timer kept ticking. It then fired
    // ensureStarted() -> initializeWorker(), spawning a Worker nobody owns and
    // nobody terminates (a leaked worker + GPUDevice).
    //
    // We fixed this by storing the timer handle and clearing it in terminate()
    // (and terminating the old singleton before replacing it in
    // getKokoroProvider).
    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    vi.mocked(consumeLoadStream).mockResolvedValueOnce({
      device: 'webgpu',
      metadata: { voices: { af_heart: {} } },
    } as any)
    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })
    expect(provider.state).toBe('ready')

    const worker = MockWorker.instances.at(-1)!
    // Crash the worker: handleWorkerError tears it down and arms the restart timer.
    worker.emitError(new Error('WebGPU device lost'))
    expect(provider.state).toBe('error')
    const instancesAfterCrash = MockWorker.instances.length

    // Terminate before the backoff elapses; the armed restart timer must be cancelled.
    provider.terminate()
    expect(provider.state).toBe('terminated')

    // Advance well past the longest backoff — no orphan worker may be created.
    await vi.advanceTimersByTimeAsync(RESTART_DELAY_MS * (MAX_RESTARTS + 1))
    expect(MockWorker.instances.length).toBe(instancesAfterCrash)
  })
})

// The webworkers `createContext` adapter is symmetric: it drives any endpoint
// exposing `postMessage` + `onmessage`. We wire a worker-side context whose
// sends cross over to the MockWorker the provider created — a real, in-process
// Eventa load + streaming-convert round-trip without a real Web Worker.
// Mirrors whisper.test.ts's bridgeWorker.
function bridgeWorker(
  mockWorker: MockWorker,
  generate: (req: { text: string, voice: string }) => AsyncGenerator<KokoroGenerateChunk>,
): void {
  const workerEndpoint: any = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage: (data: unknown) => queueMicrotask(() => mockWorker.onmessage?.({ data })),
  }
  const originalPostMessage = mockWorker.postMessage
  mockWorker.postMessage = vi.fn((data: unknown) => {
    originalPostMessage(data)
    queueMicrotask(() => workerEndpoint.onmessage?.({ data }))
  })

  const { context } = createContext(workerEndpoint)
  defineStreamInvokeHandler(context, kokoroLoadEvent, async function* (req) {
    yield { kind: 'ready', info: { device: req.device, metadata: { voices: { af_heart: {} } } } } satisfies LoadStreamItem
  })
  defineStreamInvokeHandler(context, kokoroGenerateEvent, generate)
}

describe('kokoro provider - streaming convert', () => {
  beforeEach(() => {
    runMock.mockClear()
    runMock.mockImplementation((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
    MockWorker.instances.length = 0
  })

  afterEach(() => {
    MockWorker.onCreate = null
    vi.restoreAllMocks()
  })

  it('should stream synthesized segments and accumulate them into one WAV artifact', async () => {
    MockWorker.onCreate = worker => bridgeWorker(worker, async function* () {
      yield { samples: new Float32Array([0.1, 0.2]), samplingRate: 24_000 } satisfies KokoroGenerateChunk
      yield { samples: new Float32Array([0.3]), samplingRate: 24_000 } satisfies KokoroGenerateChunk
    })

    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    const activated = await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })
    expect(activated.ok).toBe(true)
    expect(provider.state).toBe('ready')

    const wav = encodeWav(await settle(provider.invoke({ text: 'hello', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))

    // Three streamed PCM samples → 44-byte WAV header + 3 × 2-byte int16 samples.
    expect(wav.byteLength).toBe(44 + 3 * 2)
    expect(provider.state).toBe('ready')
  })
})

describe('kokoro provider - convert inactivity timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    recordDeviceLoss.mockClear()
    runMock.mockClear()
    runMock.mockImplementation((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
    MockWorker.instances.length = 0
  })

  afterEach(() => {
    MockWorker.onCreate = null
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // User request: a caller cancel must NOT restart the worker (covered above),
  // but a wedged worker should be recovered by the generation timeout instead.
  it('should restart a wedged worker via the inactivity timeout without counting it as a device loss', async () => {
    // A worker that never streams an audio segment is wedged, not crashed: the
    // native 'error' listener never fires. The provider's first-output deadline
    // (TIMEOUTS.KOKORO_GENERATE_FIRST_CHUNK) aborts the stream and surfaces a
    // TIMEOUT failure, which the catch routes through host.handleWorkerError
    // so the worker is torn down and restarted. A wedge is a TIMEOUT, not a
    // DEVICE_LOST, so device-loss accounting stays untouched.
    MockWorker.onCreate = worker => bridgeWorker(worker, async function* () {
      // Never yields an audio chunk; the worker "hangs" mid-generation.
      await new Promise<never>(() => {})
    })

    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })
    expect(provider.state).toBe('ready')
    const worker = MockWorker.instances.at(-1)!

    const converting = settle(provider.invoke({ text: 'hello', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
    // Attach before advancing: the rejection lands while the timers flush.
    const failed = expect(converting).rejects.toMatchObject({ code: 'TIMEOUT' })

    // No chunk arrives, so advancing past the first-output deadline trips the
    // timeout. advanceTimersByTimeAsync also flushes the microtasks that carry
    // the invoke to the (hanging) worker handler.
    await vi.advanceTimersByTimeAsync(TIMEOUTS.KOKORO_GENERATE_FIRST_CHUNK)

    await failed

    // The wedged worker was torn down and a restart scheduled (handleWorkerError).
    expect(worker.terminate).toHaveBeenCalled()
    expect(provider.state).toBe('error')
    // A timeout is not a device loss.
    expect(provider.deviceLossCount).toBe(0)
    expect(recordDeviceLoss).not.toHaveBeenCalled()

    // Cancel the pending restart timer so it cannot spawn an orphan worker.
    provider.terminate()
  })

  it('should re-acquire the model on the next convert after a wedge restart (Issue: bare worker after restart)', async () => {
    // ROOT CAUSE:
    //
    // On a wedge, handleWorkerError respawns a BARE worker and sets phase
    // 'idle', but the model was gone — so every subsequent convert() failed
    // 'Model not loaded. Call activate() first.' until a caller manually
    // reloaded. scheduleRestart only did:
    //
    //   ensure()        // fresh, model-less worker
    //   phase = 'idle'
    //
    // We fixed this with a load-on-demand guard in convert(): when the worker
    // came back bare ('idle') and a prior activation is remembered, it replays
    // activate before synthesizing. Recovery stays lazy (no eager reload), so a
    // model the caller has stopped using is never reloaded in the background.
    let generateCalls = 0
    MockWorker.onCreate = worker => bridgeWorker(worker, async function* () {
      generateCalls++
      // First call hangs (wedge); after the restart the second call synthesizes.
      if (generateCalls === 1) {
        await new Promise<never>(() => {})
        return
      }
      yield { samples: new Float32Array([0.1]), samplingRate: 24_000 } satisfies KokoroGenerateChunk
    })

    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4-webgpu' })
    expect(provider.state).toBe('ready')
    expect(MockWorker.instances.length).toBe(1)

    // Wedge the in-flight convert: the first-output deadline restarts the worker.
    const converting = settle(provider.invoke({ text: 'hello', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
    const failed = expect(converting).rejects.toMatchObject({ code: 'TIMEOUT' })
    await vi.advanceTimersByTimeAsync(TIMEOUTS.KOKORO_GENERATE_FIRST_CHUNK)
    await failed
    expect(provider.state).toBe('error')

    // Advance past the restart backoff: the host respawns a fresh worker (#2)
    // but leaves it BARE — recovery is lazy, so the model is not reloaded yet.
    await vi.advanceTimersByTimeAsync(RESTART_DELAY_MS)
    expect(MockWorker.instances.length).toBe(2)
    expect(provider.state).toBe('idle')

    // The next convert re-acquires the model on demand, then synthesizes.
    const wav = encodeWav(await settle(provider.invoke({ text: 'hello again', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))
    expect(provider.state).toBe('ready')
    // 44-byte WAV header + one 2-byte int16 sample.
    expect(wav.byteLength).toBe(44 + 2)

    provider.terminate()
  })

  it('should use the relaxed WASM inter-segment idle timeout for WASM loads', async () => {
    let segmentYielded = false
    MockWorker.onCreate = worker => bridgeWorker(worker, async function* () {
      // Yield segment 1 immediately
      yield { samples: new Float32Array([0.1]), samplingRate: 24_000 } satisfies KokoroGenerateChunk
      segmentYielded = true
      // Hang on segment 2
      await new Promise<never>(() => {})
    })

    const { createKokoroProvider } = await import('./client')
    const provider = createKokoroProvider()

    // The WASM catalog id selects the relaxed inter-segment budget.
    await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q4' })
    expect(provider.state).toBe('ready')

    const converting = settle(provider.invoke({ text: 'hello world', voice: 'af_heart' as any }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
    const failed = expect(converting).rejects.toMatchObject({ code: 'TIMEOUT' })

    // Flush microtasks carrying segment 1 (armed for KOKORO_GENERATE_IDLE_WASM = 30_000ms)
    await vi.advanceTimersByTimeAsync(100)
    expect(segmentYielded).toBe(true)

    // Advancing 15,000ms (well past the 5,000ms WebGPU idle timeout) must NOT trip when on WASM
    await vi.advanceTimersByTimeAsync(15_000)
    expect(provider.state).not.toBe('error')

    // Advancing the remaining 15,000ms reaches the 30,000ms WASM idle budget and trips the timeout
    await vi.advanceTimersByTimeAsync(15_000)
    await failed
    expect(provider.state).toBe('error')

    provider.terminate()
  })
})
