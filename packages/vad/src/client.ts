/**
 * Silero VAD engine.
 *
 * Implements `MeasureEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * one audio frame in, one reading out — the probability that it contains speech.
 * There is no terminal answer to wait for and none to be right about; the caller
 * runs it frame after frame and watches the number.
 *
 * The interface is a stream because measurement is one, but this caller is
 * frame-driven (the AudioWorklet hands over one 512-sample buffer per callback),
 * so a single invocation measures the frame it was given and yields one reading.
 * `shape: 'continuous'` describes the engine's behaviour across the session, not
 * a resident connection inside it.
 *
 * Failures throw rather than answering a `ContractResult`: a `MeasureEngine` has
 * no terminal value to carry a failure and no error event in its stream, and the
 * segmentation policy above this engine already treats a failed frame as
 * "not speech". A `convert`/`decide` call answers a result; this one has nowhere
 * to put one.
 */

import type {
  ContractResult,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
  EngineStream,
  MeasureEngine,
  MeasureEvent,
  MeasureManifest,
  SignalSample,
} from '@proj-airi/inference-sdk/engine-contract'
import type { VADInput, VADOutput } from '@proj-airi/inference-sdk/engines/vad'
import type { AllocationToken } from '@proj-airi/inference-sdk/gpu-resource-coordinator'

import { getGPUCoordinator, getGpuExecutor } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { createRequestId, InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { Mutex } from 'async-mutex'

/** The one model this worker runs; the catalog is closed at it. */
export const VAD_MODEL_ID = 'silero-vad'

/** What a measurement reads: one frame of audio and the rate it was sampled at. */
export interface VadMeasureInput {
  buffer: Float32Array
  sampleRate: number
}

/** The load this engine settled on. */
export interface VadLoadedModel {
  model: string
  device: string
}

/**
 * What VAD declares before any of its code runs.
 *
 * `alwaysOn`: the model is 2 MB and the microphone graph starts it once at
 * session start, so it is never released while the app runs.
 */
export const VAD_ENGINE_MANIFEST: MeasureManifest = {
  id: 'vad',
  kind: 'measure',
  name: 'Silero VAD',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['audio'],
  writes: 'signal',
  shape: 'continuous',
  residency: 'alwaysOn',
  determinism: 'deterministic',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/vad/worker.ts' },
  catalog: {
    models: [{ id: VAD_MODEL_ID, label: 'Silero VAD (v4, ~2 MB)', meta: { sampleRate: 16000 } }],
  },
}

/** VAD as the app sees it: the contract members plus its lifecycle state. */
export interface VadEngine extends MeasureEngine<VadMeasureInput, number> {
  /**
   * The same readings as `measure`, as the one stream every engine answers.
   *
   * Declared here rather than by extending `InferenceEngine`: a concrete engine
   * already extends its kind's interface, and the two `manifest` declarations
   * (`MeasureManifest` vs `InferenceEngineManifest`) are not *identical*, which
   * TypeScript refuses to merge.
   */
  invoke: (input: VadMeasureInput, options?: EngineInvokeOptions) => EngineStream<'signal', SignalSample>
  /** Load the model. `model` is the catalog id; any other id is refused. */
  activate: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** The load this engine settled on, or null before the first successful activation. */
  readonly loaded: VadLoadedModel | null
  /** Lifecycle phase; a measurement in flight is `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
}

const LOAD_TIMEOUT = 120_000
const INFERENCE_TIMEOUT = 10_000

export function createVADEngine(): VadEngine {
  let phase: VadEngine['state'] = 'idle'
  let loaded: VadLoadedModel | null = null
  let allocationToken: AllocationToken | null = null

  const operationMutex = new Mutex()

  // The residency host, GPU half unused: Silero runs on WASM, so this engine keeps
  // its executor slot and VRAM token (it allocates for the session) but hands the
  // worker's *lifetime* to the host — lazy spawn, one terminate, crash detection and
  // restart backoff, which it had been reimplementing here by hand.
  const host = createGpuWorkerHost({
    modelId: VAD_MODEL_ID,
    createWorker: () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      worker.addEventListener('error', () => {
        phase = 'error'
        operationMutex.cancel()
      })
      return worker
    },
    createRpc: worker => ({ worker }),
    inactivityTtlMs: null,
    onTerminate: () => {
      operationMutex.cancel()
    },
  })

  function destroyWorker(): void {
    host.terminate()
  }

  function ensureWorker(): Worker {
    return host.ensure().worker
  }

  /**
   * Wait for a specific message type from the worker, filtered by requestId.
   * Uses the unified protocol message types.
   */
  function waitForMessage<T = any>(
    w: Worker,
    requestId: string,
    targetType: string,
    timeout: number,
    onOther?: (data: any) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      let timeoutId: ReturnType<typeof setTimeout> | undefined
      let abortListener: (() => void) | null = null

      const cleanup = (): void => {
        if (timeoutId !== undefined)
          clearTimeout(timeoutId)
        w.removeEventListener('message', handler)
        if (abortListener && signal)
          signal.removeEventListener('abort', abortListener)
      }

      function handler(event: MessageEvent): void {
        if (event.data.requestId !== requestId)
          return

        if (event.data.type === targetType) {
          cleanup()
          resolve(event.data as T)
        }
        else if (event.data.type === 'error') {
          cleanup()
          const code = event.data.payload?.code
          if (code === 'CANCELLED')
            reject(new InferenceAbortError(event.data.payload?.message))
          else
            reject(new Error(event.data.payload?.message ?? 'Worker error'))
        }
        else {
          onOther?.(event.data)
        }
      }

      w.addEventListener('message', handler)

      timeoutId = setTimeout(() => {
        cleanup()
        reject(new Error(`VAD: timeout after ${timeout}ms`))
      }, timeout)

      if (signal) {
        if (signal.aborted) {
          cleanup()
          w.postMessage({ type: 'cancel', requestId: createRequestId(), targetRequestId: requestId })
          reject(new InferenceAbortError(typeof signal.reason === 'string' ? signal.reason : undefined))
          return
        }
        abortListener = () => {
          cleanup()
          w.postMessage({ type: 'cancel', requestId: createRequestId(), targetRequestId: requestId })
          const reason = signal.reason
          reject(reason instanceof Error ? reason : new InferenceAbortError(typeof reason === 'string' ? reason : undefined))
        }
        signal.addEventListener('abort', abortListener)
      }
    })
  }

  /** The activation itself, throwing; `activate` reports the failure instead. */
  async function activateOrThrow(options?: EngineActivationOptions): Promise<EngineActivationReport> {
    // One model, fixed device: a different id is a misconfiguration, not a custom
    // model the worker could read.
    if (options?.model && options.model !== VAD_MODEL_ID)
      throw new Error(`unknown VAD model '${options.model}'; this engine runs ${VAD_MODEL_ID}`)

    throwIfAborted(options?.signal)

    return operationMutex.runExclusive(async () => {
      throwIfAborted(options?.signal)
      phase = 'loading'
      updateInferenceStatus(VAD_MODEL_ID, { state: 'downloading', device: 'wasm' })

      return getGpuExecutor().run(VAD_MODEL_ID, GPU_PRIORITY.STT_LOAD + 1, async () => {
        throwIfAborted(options?.signal)
        const w = ensureWorker()
        const requestId = createRequestId()

        const loadedPromise = waitForMessage(w, requestId, 'model-ready', LOAD_TIMEOUT, (data) => {
          if (data.type === 'progress' && options?.onProgress) {
            const payload = data.payload
            options.onProgress({
              phase: payload.phase ?? 'download',
              percent: payload.percent ?? -1,
              message: payload.message,
              file: payload.file,
              loaded: payload.loaded,
              total: payload.total,
            })
          }
        }, options?.signal)

        w.postMessage({ type: 'load-model', requestId, modelId: VAD_MODEL_ID, device: 'wasm' })

        let loadedResponse: any
        try {
          loadedResponse = await loadedPromise
        }
        catch (error) {
          phase = 'error'
          updateInferenceStatus(VAD_MODEL_ID, { state: 'error' })
          throw error
        }

        const actualDevice = loadedResponse?.device ?? 'wasm'

        // Track GPU/WASM memory allocation (Silero is tiny, ~2 MB footprint)
        const coordinator = getGPUCoordinator()
        if (allocationToken)
          coordinator.release(allocationToken)
        allocationToken = coordinator.requestAllocation(VAD_MODEL_ID, 2 * 1024 * 1024)

        loaded = { model: VAD_MODEL_ID, device: actualDevice }
        phase = 'ready'
        updateInferenceStatus(VAD_MODEL_ID, { state: 'ready', device: actualDevice })

        return { model: VAD_MODEL_ID, details: { device: actualDevice } }
      }, { signal: options?.signal })
    })
  }

  async function activate(options?: EngineActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    try {
      return { ok: true, value: await activateOrThrow(options) }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  /** One frame in, one probability out. Throws; the contract has no result here. */
  async function detect(input: VadMeasureInput, signal?: AbortSignal): Promise<number> {
    throwIfAborted(signal)
    return operationMutex.runExclusive(async () => {
      throwIfAborted(signal)
      // The host owns the handle; a null rpc is the same "not spawned" this check
      // used to read off its own variable.
      const worker = host.rpc?.worker
      if (!worker || (phase !== 'ready' && phase !== 'running'))
        throw new Error('VAD model not loaded. Call activate() first.')

      phase = 'running'
      const requestId = createRequestId()

      const resultPromise = waitForMessage<any>(
        worker,
        requestId,
        'inference-result',
        INFERENCE_TIMEOUT,
        undefined,
        signal,
      )

      // Transferable buffer optimization to prevent main thread blocking copy overhead
      const bufferCopy = new Float32Array(input.buffer)
      worker.postMessage(
        {
          type: 'run-inference',
          requestId,
          input: {
            buffer: bufferCopy,
            sampleRate: input.sampleRate,
          } as VADInput,
        },
        [bufferCopy.buffer],
      )

      let result: any
      try {
        result = await resultPromise
      }
      catch (error) {
        phase = 'ready'
        throw error
      }

      phase = 'ready'
      const output = result.output as VADOutput
      return output.speechProb
    })
  }

  async function* measure(
    input: VadMeasureInput,
    options?: EngineInvokeOptions,
  ): AsyncIterable<MeasureEvent<number>> {
    // One frame, one reading: the caller's cadence is the audio callback's, not
    // this stream's.
    yield { type: 'reading', at: Date.now(), value: await detect(input, options?.signal) }
  }

  function terminate(): void {
    operationMutex.cancel()
    destroyWorker()
    if (allocationToken) {
      removeInferenceStatus(VAD_MODEL_ID)
      getGPUCoordinator().release(allocationToken)
      allocationToken = null
    }
    loaded = null
    phase = 'terminated'
  }

  return {
    manifest: VAD_ENGINE_MANIFEST,
    activate,
    /**
     * The same readings as `measure`, as the one stream every engine answers.
     *
     * `at` is -1 because a continuous stream has no end to normalize against, and
     * `value` is already the probability the measure reports. Nothing marks an
     * item `done`: this stream never completes.
     */
    async* invoke(input: VadMeasureInput, options?: EngineInvokeOptions) {
      for await (const reading of measure(input, options))
        yield { value: { at: -1 as const, value: reading.value }, done: false }
    },
    measure,
    terminate,
    get loaded() { return loaded },
    get state() { return phase },
  }
}

let sharedEngine: VadEngine | null = null

/** The process-wide VAD engine; the worker spawns on first activation. */
export function getVADEngine(): VadEngine {
  sharedEngine ??= createVADEngine()
  return sharedEngine
}
