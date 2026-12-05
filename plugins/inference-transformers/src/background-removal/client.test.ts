import type { BackgroundRemovalResult, LoadStreamItem } from '@proj-airi/inference-sdk/contract'

import { defineInvokeHandler, defineStreamInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { MODEL_NAMES, RESTART_DELAY_MS } from '@proj-airi/inference-sdk/constants'
import { backgroundRemovalLoadEvent, backgroundRemovalProcessEvent } from '@proj-airi/inference-sdk/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock Worker globally since it's not available in Node. Eventa's webworkers
// main adapter (`createContext(worker)`) drives the worker through the
// `onmessage`/`onerror`/`onmessageerror` properties and `postMessage`, while
// the GPU worker host attaches its own `addEventListener('error', …)` for
// device-loss resilience — so the mock supports both. Mirrors kokoro/client.test.ts.
class MockWorker {
  static instances: MockWorker[] = []
  /**
   * Optional hook fired on construction. Lets a test attach a worker-side Eventa
   * context (see `bridgeWorker`) so a full load/process round-trip runs in-process
   * without a real Web Worker. Cleared between describes.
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
}
vi.stubGlobal('Worker', MockWorker)

// Mock dependencies that require browser APIs or Vue
// The engines report through the SDK's injected runtime. Stand in a worker
// factory so `createEngineWorker` spawns the mocked Worker below, and no-op
// status sinks (the real sink forwards to the app's store).
vi.mock('@proj-airi/inference-sdk/runtime', () => ({
  createEngineWorker: vi.fn(() => new Worker('mock://engine-worker', { type: 'module' })),
  updateInferenceStatus: vi.fn(),
  removeInferenceStatus: vi.fn(),
}))

const runMock = vi.fn((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
vi.mock('@proj-airi/inference-sdk/coordinator', () => ({
  getGPUCoordinator: () => ({
    requestAllocation: vi.fn(() => ({ modelId: 'test', estimatedBytes: 0 })),
    release: vi.fn(),
    touch: vi.fn(),
    recordDeviceLoss: vi.fn(),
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

describe('background removal engine - lifecycle', () => {
  beforeEach(() => {
    runMock.mockClear()
    runMock.mockImplementation((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
    MockWorker.instances.length = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should create an engine with idle state', async () => {
    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()
    expect(engine.state).toBe('idle')
  })

  it('should transition to terminated state after calling terminate', async () => {
    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()
    engine.terminate()
    expect(engine.state).toBe('terminated')
  })

  it('should declare itself as a convert engine with one model', async () => {
    const { BACKGROUND_REMOVAL_ENGINE_MANIFEST, createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()

    expect(engine.manifest.kind).toBe('convert')
    expect(engine.manifest.reads).toEqual(['image'])
    expect(engine.manifest.writes).toBe('image')
    expect(engine.manifest.catalog?.models?.map(model => model.id)).toEqual(['Xenova/modnet'])
    expect(engine.manifest).toBe(BACKGROUND_REMOVAL_ENGINE_MANIFEST)
  })

  it('should refuse a model it does not ship', async () => {
    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()

    const result = await engine.activate({ model: 'someone/else' })

    expect(result).toMatchObject({ ok: false, error: { code: 'LOAD_FAILED' } })
  })

  it('should fail processing before the model is ready without changing lifecycle state', async () => {
    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()

    // NOTICE:
    // ImageData is a DOM type with no Node global. The not-loaded guard rejects
    // before the engine ever reads the image, so a structural stand-in is enough.
    // Root cause: this is a node-project unit test, not Vitest browser mode.
    // Removal condition: move to a *.browser.test.ts if real ImageData (alpha
    // mask application) handling needs coverage.
    const fakeImage = { data: new Uint8ClampedArray(4), width: 1, height: 1 } as unknown as ImageData

    const result = await engine.convert(fakeImage)
    expect(result).toMatchObject({ ok: false, error: { message: 'Model not loaded. Call activate() first.' } })
    expect(engine.state).toBe('idle')
  })

  it('should resolve a cancelled load as CANCELLED rather than throwing', async () => {
    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()
    const controller = new AbortController()
    controller.abort('cancel preload')

    const result = await engine.activate({ signal: controller.signal })
    expect(result).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
  })

  it('should pass the caller abort signal through to the GPU executor', async () => {
    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()
    const controller = new AbortController()

    const loading = engine.activate({ signal: controller.signal })

    await vi.waitFor(() => expect(runMock).toHaveBeenCalled())

    expect(runMock).toHaveBeenCalledWith(
      MODEL_NAMES.BG_REMOVAL,
      expect.any(Number),
      expect.any(Function),
      { signal: controller.signal },
    )
    const worker = MockWorker.instances.at(-1)!
    expect(worker.postMessage).toHaveBeenCalled()

    controller.abort('cancel preload')
    await loading
  })
})

// The webworkers `createContext` adapter is symmetric: it drives any endpoint
// exposing `postMessage` + `onmessage`/`onerror`. We reuse it for the worker
// side too, wiring a fake endpoint whose sends cross over to the MockWorker the
// engine created — giving a real, in-process Eventa load/process round-trip
// without a real Web Worker. Mirrors whisper/client.test.ts's bridgeWorker.
function bridgeWorker(
  mockWorker: MockWorker,
  process: () => Promise<BackgroundRemovalResult>,
): void {
  const workerEndpoint: any = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    // worker -> main: deliver to the engine's context (set on mockWorker.onmessage).
    postMessage: (data: unknown) => queueMicrotask(() => mockWorker.onmessage?.({ data })),
  }
  const originalPostMessage = mockWorker.postMessage
  // main -> worker: keep the spy's recording, then relay to the worker context.
  mockWorker.postMessage = vi.fn((data: unknown) => {
    originalPostMessage(data)
    queueMicrotask(() => workerEndpoint.onmessage?.({ data }))
  })

  const { context } = createContext(workerEndpoint)
  defineStreamInvokeHandler(context, backgroundRemovalLoadEvent, async function* (req) {
    yield { kind: 'ready', info: { device: req.device } } satisfies LoadStreamItem
  })
  defineInvokeHandler(context, backgroundRemovalProcessEvent, () => process())
}

describe('background removal engine - worker error during processing', () => {
  beforeEach(() => {
    runMock.mockClear()
    runMock.mockImplementation((_id: string, _p: number, work: (slot: { yield: () => Promise<void> }) => Promise<unknown>) => work({ yield: async () => {} }))
    MockWorker.instances.length = 0
  })

  afterEach(() => {
    MockWorker.onCreate = null
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // https://github.com/moeru-ai/airi PR review: chatgpt-codex-connector
  it('should preserve error state when a fatal worker error races an in-flight process (Issue: worker-error state masking)', async () => {
    // ROOT CAUSE:
    //
    // If a fatal worker 'error' fires while convert() is in flight, the host's
    // native error listener (handleWorkerError) flips phase -> 'error', cancels
    // the mutex, and aborts the in-flight invoke via `inflightAbort`. The
    // engine's catch ran the recovery path; an unconditional `setPhase('ready')`
    // there would resurrect 'ready' over the host's 'error' and leave a dead
    // worker installed, so later calls passed the ready-state guard and
    // dispatched work to it.
    //
    // We fixed this by only restoring 'ready' for request-level failures
    // (caller cancellation, where `options.signal` is aborted). A racing worker
    // crash is not caller-aborted, so the catch rethrows and the host's 'error'
    // phase is left intact (handleWorkerError is idempotent), and later calls
    // fail the ready-state guard.
    let rejectProcess!: (reason: unknown) => void
    const processGate = new Promise<BackgroundRemovalResult>((_, reject) => {
      rejectProcess = reject
    })

    MockWorker.onCreate = worker => bridgeWorker(worker, () => processGate)

    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()

    await engine.activate()
    expect(engine.state).toBe('ready')

    // NOTICE:
    // ImageData is a DOM type with no Node global. The bridged process handler
    // never reads the pixels (it awaits the gate), so a structural stand-in is
    // enough. Root cause: this is a node-project unit test, not Vitest browser
    // mode. Removal condition: move to a *.browser.test.ts if real ImageData
    // (alpha mask application) handling needs coverage.
    const fakeImage = { data: new Uint8ClampedArray(4), width: 1, height: 1 } as unknown as ImageData
    const processing = engine.convert(fakeImage)

    // Wait until the invoke has reached the (gated) worker handler so the
    // engine has committed to state === 'processing'.
    await vi.waitFor(() => expect(engine.state).toBe('processing'))

    // Fatal worker error: the host's native listener flips phase -> 'error',
    // cancels the mutex, and aborts the in-flight invoke (the gate rejection
    // below simulates the worker-side close on the next tick).
    const worker = MockWorker.instances.at(-1)!
    worker.emitError(new Error('WebGPU device lost mid-process'))
    expect(engine.state).toBe('error')

    rejectProcess(new Error('worker died'))
    expect((await processing).ok).toBe(false)

    // The catch must not resurrect 'ready' over the host's 'error'.
    expect(engine.state).toBe('error')

    // A later call must fail the ready-state guard instead of dispatching to the
    // dead worker.
    const after = await engine.convert(fakeImage)
    expect(after).toMatchObject({ ok: false, error: { message: 'Model not loaded. Call activate() first.' } })

    // Cancel the pending restart timer the crash armed so it cannot spawn an
    // orphan worker after the test.
    engine.terminate()
  })

  it('should tear down the dead worker and auto-restart a fresh one after a fatal worker error', async () => {
    // The GPU worker host owns crash recovery: handleWorkerError tears the
    // crashed worker down (so it cannot be reused) and schedules a respawn with
    // backoff. Advancing past the backoff spawns a fresh worker and returns the
    // engine to 'idle', inviting the next activate(). Mirrors kokoro/whisper,
    // which share the same host.
    vi.useFakeTimers()

    MockWorker.onCreate = worker => bridgeWorker(worker, () => Promise.resolve({
      maskData: new Uint8Array(1),
      width: 1,
      height: 1,
    }))

    const { createBackgroundRemovalEngine } = await import('./client')
    const engine = createBackgroundRemovalEngine()

    await engine.activate()
    expect(engine.state).toBe('ready')
    expect(MockWorker.instances.length).toBe(1)
    const crashed = MockWorker.instances.at(-1)!

    crashed.emitError(new Error('WebGPU device lost'))
    expect(engine.state).toBe('error')
    // The crashed worker must be torn down so it cannot be reused.
    expect(crashed.terminate).toHaveBeenCalled()

    // Auto-restart: after the backoff a fresh worker is spawned and the engine
    // returns to 'idle' (no model loaded yet).
    await vi.advanceTimersByTimeAsync(RESTART_DELAY_MS)
    expect(MockWorker.instances.length).toBe(2)
    expect(engine.state).toBe('idle')

    // A fresh activate() recovers to ready on the new worker.
    await engine.activate()
    expect(engine.state).toBe('ready')

    engine.terminate()
  })
})
