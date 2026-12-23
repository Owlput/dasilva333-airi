/**
 * Background removal provider: one image in, the same image with its background alpha at 0.
 *
 * The worker returns the raw mask and the alpha compositing happens here; worker lifecycle,
 * the GPU slot and the status sink belong to the host.
 */

import type {
  ContractResult,
  ConvertManifest,
  InferenceProvider,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '@proj-airi/inference-sdk/provider-contract'

import { defineInvoke, defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { backgroundRemovalLoadEvent, backgroundRemovalProcessEvent, consumeLoadStream, signalWithTimeout } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { INFERENCE_PROVIDER_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/provider-contract'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'

export interface BackgroundRemovalProvider extends InferenceProvider<'image', ImageData> {
  /** Load the resident matting model. One model; naming another is refused. */
  activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  readonly state: 'idle' | 'loading' | 'ready' | 'processing' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this provider. */
  readonly deviceLossCount: number
}

/** The one matting model this provider ships; the manifest publishes it as its catalog. */
export const BACKGROUND_REMOVAL_MODEL_ID = 'Xenova/modnet'

/** What background removal declares: `unary`, and a catalog of one entry — the worker is MODNet. */
export const BACKGROUND_REMOVAL_PROVIDER_MANIFEST: ConvertManifest = {
  id: 'background-removal',
  kind: 'convert',
  name: 'Background Removal (MODNet)',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['image'],
  writes: 'image',
  shape: 'unary',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'stateless',
  requirements: { webgpu: true, worker: true },
}

const LOAD_TIMEOUT = TIMEOUTS.BG_REMOVAL_LOAD
const PROCESS_TIMEOUT = TIMEOUTS.BG_REMOVAL_PROCESS

/** Bind the Eventa load and process clients to a freshly created worker. */
function createBgRemovalRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, backgroundRemovalLoadEvent),
    process: defineInvoke(context, backgroundRemovalProcessEvent),
  }
}

type BgRemovalRpc = ReturnType<typeof createBgRemovalRpc>

export function createBackgroundRemovalProvider(): BackgroundRemovalProvider {
  const host = createGpuWorkerHost<BgRemovalRpc>({
    modelId: MODEL_NAMES.BG_REMOVAL,
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createBgRemovalRpc,
    onTerminate: () => removeInferenceStatus(MODEL_NAMES.BG_REMOVAL),
  })

  async function activate(options?: ProviderActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    if (options?.model && options.model !== BACKGROUND_REMOVAL_MODEL_ID) {
      return {
        ok: false,
        error: {
          behavior: 'stop',
          code: 'LOAD_FAILED',
          message: `unknown background-removal model '${options.model}'; this provider only ships '${BACKGROUND_REMOVAL_MODEL_ID}'`,
        },
      }
    }

    // NOTICE: Proactive WASM promotion after repeated device-loss events.
    const requestedDevice = host.promoteDevice('webgpu')

    try {
      throwIfAborted(options?.signal)

      const device = await host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        host.setPhase('loading')
        updateInferenceStatus(MODEL_NAMES.BG_REMOVAL, { state: 'downloading', device: requestedDevice })

        return host.runOnGpu(MODEL_NAMES.BG_REMOVAL, GPU_PRIORITY.BG_REMOVAL_LOAD, options?.signal, async ({ crashSignal }) => {
          throwIfAborted(options?.signal)
          const rpc = host.ensure()

          const stream = rpc.load(
            { device: requestedDevice },
            {
              signal: AbortSignal.any([
                signalWithTimeout(options?.signal, LOAD_TIMEOUT),
                crashSignal,
              ]),
            },
          )

          let info
          try {
            info = await consumeLoadStream(stream, (progress) => {
              updateInferenceStatus(MODEL_NAMES.BG_REMOVAL, { progress })
              options?.onProgress?.(progress)
            }).catch((error) => {
              // Normalize caller-driven aborts so the outer catch reports CANCELLED.
              if (options?.signal?.aborted) {
                throw new InferenceAbortError(typeof options.signal.reason === 'string'
                  ? options.signal.reason
                  : undefined)
              }
              throw error
            })
          }
          catch (error) {
            host.setPhase('error')
            updateInferenceStatus(MODEL_NAMES.BG_REMOVAL, { state: 'error' })
            throw error
          }

          host.allocate(MODEL_NAMES.BG_REMOVAL, MODEL_VRAM_ESTIMATES[MODEL_NAMES.BG_REMOVAL] ?? 25 * 1024 * 1024)

          host.setPhase('ready')
          updateInferenceStatus(MODEL_NAMES.BG_REMOVAL, { state: 'ready', device: info.device })
          host.recordSuccess()
          return info.device
        })
      })

      return {
        ok: true,
        value: {
          model: BACKGROUND_REMOVAL_MODEL_ID,
          details: { device },
        },
      }
    }
    catch (error) {
      // Don't route cancellation through handleWorkerError — it is not a worker
      // failure and must not trigger restart logic.
      if ((error as Error)?.name !== 'AbortError') {
        host.handleWorkerError(error instanceof Error
          ? error
          : new Error(String(error)))
      }
      return {
        ok: false,
        error: toContractFailure(error, 'load'),
      }
    }
  }

  async function removeBackground(
    imageData: ImageData,
    options?: ProviderInvokeOptions,
  ): Promise<ContractResult<ImageData>> {
    // Model-not-loaded is a request-level failure, not a worker death: sentinel
    // it so the catch below reports it without tearing the worker down.
    const notReadyError = new Error('Model not loaded. Call activate() first.')

    try {
      throwIfAborted(options?.signal)

      const output = await defaultPerfTracer.withMeasure('inference', 'bg-removal-process', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError

        host.touch()
        host.setPhase('busy')

        const pixelsCopy = new Uint8ClampedArray(imageData.data)
        let result
        try {
          // `crashSignal` aborts the in-flight process on worker death so the GPU
          // slot frees immediately; see {@link GpuWorkerHost.runOnGpu}.
          result = await host.runOnGpu(MODEL_NAMES.BG_REMOVAL, GPU_PRIORITY.BG_REMOVAL_PROCESS, options?.signal, ({ crashSignal }) => host.rpc!.process(
            { imageData: pixelsCopy, width: imageData.width, height: imageData.height },
            {
              signal: AbortSignal.any([
                signalWithTimeout(options?.signal, PROCESS_TIMEOUT),
                crashSignal,
              ]),
              transfer: [pixelsCopy.buffer],
            },
          ))
        }
        catch (error) {
          // A caller cancellation is request-level, not a worker death: the worker
          // and loaded model are intact, so restore 'ready' and surface
          // AbortError. Genuine failures (timeout, worker crash) fall through to
          // the catch below -> host.handleWorkerError.
          if (options?.signal?.aborted) {
            host.setPhase('ready')
            throw new InferenceAbortError(typeof options.signal.reason === 'string'
              ? options.signal.reason
              : undefined)
          }
          throw error
        }

        const output = new ImageData(
          new Uint8ClampedArray(imageData.data),
          imageData.width,
          imageData.height,
        )
        const maskData = result.maskData
        for (let i = 0; i < maskData.length; i++) {
          output.data[4 * i + 3] = maskData[i]
        }

        host.setPhase('ready')
        host.recordSuccess()
        return output
      }), { width: imageData.width, height: imageData.height })

      return { ok: true, value: output }
    }
    catch (error) {
      // notReadyError and caller cancellation are request-level and must not tear
      // the worker down or trigger restart logic — mirrors activate's guard above.
      const requestLevel = error === notReadyError || (error as Error)?.name === 'AbortError'
      if (!requestLevel) {
        host.handleWorkerError(error instanceof Error
          ? error
          : new Error(String(error)))
      }
      return {
        ok: false,
        error: toContractFailure(error, 'inference'),
      }
    }
  }

  return {
    manifest: BACKGROUND_REMOVAL_PROVIDER_MANIFEST,
    activate,
    invoke: unary<'image', ImageData, ImageData>(removeBackground),
    terminate: host.terminate,
    get state() {
      return host.phase === 'busy'
        ? 'processing'
        : host.phase
    },
    get deviceLossCount() { return host.deviceLossCount },
  }
}
