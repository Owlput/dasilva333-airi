/**
 * Local Moondream2 VLM provider: an image and a question in, an answer out.
 *
 * The worker returns one string, not a token stream, so the manifest declares `unary`;
 * worker lifecycle, the GPU slot and the status sink belong to the host.
 */

import type {
  ContractResult,
  GenerateEvent,
  GenerateManifest,
  InferenceProvider,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '@proj-airi/inference-sdk/provider-contract'

import { defineInvoke, defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { consumeLoadStream, moondreamLoadEvent, moondreamProcessEvent, moondreamUnloadEvent, signalWithTimeout } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { fromGenerate, INFERENCE_PROVIDER_CONTRACT_VERSION, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/provider-contract'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'

/** The one repo this worker runs; the catalog is closed at it. */
export const MOONDREAM_MODEL_ID = 'Xenova/moondream2'

/** What a Moondream generation reads: the image, and what to ask about it; absent means a caption. */
export interface MoondreamGenerateInput {
  /** Data URL or remote URL of the image to look at. */
  imageUrl: string
  /** What to ask about it; the worker's caption prompt when absent. */
  prompt?: string
}

/** The load this provider settled on, after device fallback. */
export interface MoondreamLoadedModel {
  model: string
  /** The device actually used, which may differ from the one requested. */
  device: string
}

/** Moondream2 as the app sees it: the contract members plus its lifecycle state. */
export interface LocalMoondreamProvider extends InferenceProvider<'text', MoondreamGenerateInput> {
  /** Load the model. `model` is the catalog id; any other id is refused. */
  activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  /** The load this provider settled on, or null before the first successful activation. */
  readonly loaded: MoondreamLoadedModel | null
  /** Lifecycle phase; `busy` is reported as `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this provider. */
  readonly deviceLossCount: number
}

/** What Moondream2 declares: `unary`, and a closed catalog of one repo — any other id is refused. */
export const MOONDREAM_PROVIDER_MANIFEST: GenerateManifest = {
  id: 'moondream',
  kind: 'generate',
  name: 'Moondream2 VLM',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['image', 'text'],
  writes: 'text',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { webgpu: true, wasm: true, worker: true },
}

const LOAD_TIMEOUT = TIMEOUTS.LOCAL_VLM_LOAD
const PROCESS_TIMEOUT = TIMEOUTS.LOCAL_VLM_PROCESS

function createMoondreamRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, moondreamLoadEvent),
    process: defineInvoke(context, moondreamProcessEvent),
    unload: defineInvoke(context, moondreamUnloadEvent),
  }
}

type MoondreamRpc = ReturnType<typeof createMoondreamRpc>

export function createLocalMoondreamProvider(): LocalMoondreamProvider {
  let loaded: MoondreamLoadedModel | null = null

  const host = createGpuWorkerHost<MoondreamRpc>({
    modelId: MODEL_NAMES.MOONDREAM,
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createMoondreamRpc,
    onTerminate: () => {
      removeInferenceStatus(MODEL_NAMES.MOONDREAM)
      loaded = null
    },
  })

  /** The activation itself, throwing; `activate` reports the failure instead. */
  async function activateOrThrow(options?: ProviderActivationOptions): Promise<ProviderActivationReport> {
    // The worker loads one repo at a fixed dtype, so a catalog id it does not
    // ship is a misconfiguration rather than a custom model.
    if (options?.model && options.model !== MOONDREAM_MODEL_ID)
      throw new Error(`unknown Moondream model '${options.model}'; this provider runs ${MOONDREAM_MODEL_ID}`)

    const requestedDevice = host.promoteDevice('webgpu')
    throwIfAborted(options?.signal)

    return host.runExclusive(async () => {
      throwIfAborted(options?.signal)
      host.setPhase('loading')
      updateInferenceStatus(MODEL_NAMES.MOONDREAM, { state: 'downloading', device: requestedDevice })

      return host.runOnGpu(MODEL_NAMES.MOONDREAM, GPU_PRIORITY.MOONDREAM_LOAD, options?.signal, async ({ crashSignal }) => {
        throwIfAborted(options?.signal)
        const rpc = host.ensure()

        const hfToken = typeof localStorage !== 'undefined'
          ? localStorage.getItem('settings/connection/hf-token') || undefined
          : undefined

        const stream = rpc.load(
          { device: requestedDevice, hfToken },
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
            updateInferenceStatus(MODEL_NAMES.MOONDREAM, { progress })
            options?.onProgress?.(progress)
          }).catch((error) => {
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
          updateInferenceStatus(MODEL_NAMES.MOONDREAM, { state: 'error' })
          throw error
        }

        const estimate = MODEL_VRAM_ESTIMATES[MODEL_NAMES.MOONDREAM] ?? 700 * 1024 * 1024
        host.allocate(MODEL_NAMES.MOONDREAM, estimate)
        loaded = { model: MOONDREAM_MODEL_ID, device: info.device }
        host.setPhase('ready')
        updateInferenceStatus(MODEL_NAMES.MOONDREAM, { state: 'ready', device: info.device })
        host.recordSuccess()

        return {
          model: MOONDREAM_MODEL_ID,
          details: { device: info.device },
        }
      })
    })
  }

  async function activate(options?: ProviderActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    try {
      return { ok: true, value: await activateOrThrow(options) }
    }
    catch (error) {
      // Cancellation is not a worker failure and must not trigger restart logic.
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

  function generate(
    input: MoondreamGenerateInput,
    options?: ProviderInvokeOptions,
  ): AsyncIterable<GenerateEvent<string>> {
    return streamFromProducer<string>(async () => generateText(input, options))
  }

  /** The invoke itself, throwing; the stream reports the failure. */
  async function generateText(input: MoondreamGenerateInput, options?: ProviderInvokeOptions): Promise<string> {
    throwIfAborted(options?.signal)
    const notReadyError = new Error('Local Moondream2 model not loaded. Call activate() first.')

    try {
      return await defaultPerfTracer.withMeasure('inference', 'moondream-process', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError

        host.touch()
        host.setPhase('busy')

        let result
        try {
          result = await host.runOnGpu(MODEL_NAMES.MOONDREAM, GPU_PRIORITY.MOONDREAM_PROCESS, options?.signal, ({ crashSignal }) => host.rpc!.process(
            {
              imageUrl: input.imageUrl,
              prompt: input.prompt,
            },
            {
              signal: AbortSignal.any([
                signalWithTimeout(options?.signal, PROCESS_TIMEOUT),
                crashSignal,
              ]),
            },
          ))
        }
        catch (error) {
          if (options?.signal?.aborted) {
            host.setPhase('ready')
            throw new InferenceAbortError(typeof options.signal.reason === 'string'
              ? options.signal.reason
              : undefined)
          }
          throw error
        }

        host.setPhase('ready')
        host.recordSuccess()
        return result.text
      }))
    }
    catch (error) {
      // notReadyError and caller cancellation are request-level — don't tear the
      // worker down or trigger restart logic.
      if (error !== notReadyError && (error as Error)?.name !== 'AbortError') {
        host.handleWorkerError(error instanceof Error
          ? error
          : new Error(String(error)))
      }
      throw error
    }
  }

  return {
    manifest: MOONDREAM_PROVIDER_MANIFEST,
    activate,
    invoke: fromGenerate<'text', MoondreamGenerateInput, string>(generate),
    terminate: host.terminate,
    get loaded() { return loaded },
    get state() {
      return host.phase === 'busy'
        ? 'running'
        : host.phase
    },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let sharedMoondreamProvider: LocalMoondreamProvider | null = null

/** The process-wide Moondream provider; the worker spawns on first use. */
export function getMoondreamProvider(): LocalMoondreamProvider {
  sharedMoondreamProvider ??= createLocalMoondreamProvider()
  return sharedMoondreamProvider
}
