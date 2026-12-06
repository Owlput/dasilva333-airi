/**
 * Main-thread engine for the FlowMDM worker.
 *
 * Implements `GenerateEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * one prompt in, one motion artifact out, with the pipeline's stages reported
 * as progress while it runs. The worker is spawned here with
 * `new Worker(new URL('./worker.ts', import.meta.url))`, so the app never learns
 * an engine's script location.
 *
 * Two things this layer owns that the worker must not:
 * - **The GPU slot.** Text-to-motion is user-initiated but never in a
 *   conversation's latency path, so it runs at `GPU_PRIORITY.FLOWMDM_GENERATE`
 *   and hands the slot over at every step boundary — a queued TTS or vision unit
 *   is not stuck behind the whole diffusion schedule.
 * - **Cancellation.** The caller's signal reaches the worker through the
 *   transport, which aborts the handler's context; the loop stops at its next
 *   step instead of running to completion invisibly.
 *
 * There is no `activate`: the first generate builds the ONNX session, and there
 * is no model id to choose — this worker runs exactly one pipeline.
 */

import type { EngineInvokeOptions, EngineStream, GenerateEngine, GenerateEvent, GenerateManifest, MotionClip } from '@proj-airi/inference-sdk/engine-contract'
import type { WorkerClient } from '@proj-airi/worker-sdk/client'

import type { FlowMdmGenerateRequest } from './contract'

import { getGpuExecutor } from '@proj-airi/inference-sdk/coordinator'
import { fromGenerate, INFERENCE_ENGINE_CONTRACT_VERSION, streamFromProducer } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createWorkerClient } from '@proj-airi/worker-sdk/client'
import { createEventaClientTransport } from '@proj-airi/worker-sdk/transport/eventa-main'

import { flowMdmContract } from './contract'

/** Model id used for the GPU slot and, later, the VRAM ledger. */
export const FLOWMDM_MODEL_ID = 'flowmdm'

/**
 * The step count the app asks for unless it chooses another.
 *
 * The fifty-step schedule the pipeline was tuned at. It lives here, beside the
 * engine, so the number is a caller's default rather than a worker constant the
 * caller cannot see — `numSteps` is a request field.
 */
export const DEFAULT_FLOWMDM_STEPS = 50

/** The artifact: HumanML3D features for `seqLen` frames, plus the frame count. */
export interface GeneratedMotion {
  features: Float32Array
  seqLen: number
}

/**
 * What FlowMDM declares before any of its code runs.
 *
 * `shape` is `progressive`: the DDIM loop refines one answer and earlier steps are
 * superseded, which is exactly what the shape axis means — the caller wants to
 * watch it converge (and to stop it), not to consume each step.
 */
export const FLOWMDM_ENGINE_MANIFEST: GenerateManifest = {
  id: 'flowmdm',
  kind: 'generate',
  name: 'FlowMDM Text-to-Motion',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'motion',
  shape: 'progressive',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { webgpu: true, worker: true },
  entry: { worker: '@proj-airi/inference-onnxruntime/flowmdm/worker.ts' },
  // One ONNX graph, so one model: the denoiser is fixed and the CLIP encoder is
  // its text preprocessing. Publishing itself keeps the manifest complete even
  // though there is nothing to choose between.
  catalog: {
    models: [{ id: FLOWMDM_MODEL_ID, label: 'FlowMDM (ONNX denoiser)' }],
  },
}

export interface FlowMdmEngine extends GenerateEngine<FlowMdmGenerateRequest, GeneratedMotion> {
  /**
   * The same answer as `generate`, as the one stream every engine answers.
   *
   * The DDIM loop reports each step, which carries no artifact; the clip is the one
   * item and it is marked `done`. `MotionClip` is this engine's `GeneratedMotion`
   * under the contract's name, so the mapping is an identity.
   */
  invoke: (request: FlowMdmGenerateRequest, options?: EngineInvokeOptions) => EngineStream<'motion'>
  /** Terminate the worker; the next `generate` spawns a fresh one. */
  terminate: () => void
}

let client: WorkerClient<typeof flowMdmContract> | null = null

function getClient(): WorkerClient<typeof flowMdmContract> {
  client ??= createWorkerClient({
    contract: flowMdmContract,
    transport: createEventaClientTransport({
      createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    }),
  })
  return client
}

let globalEngine: FlowMdmEngine | null = null

export function createFlowMdmEngine(): FlowMdmEngine {
  /**
   * Stream the worker's stages as contract events.
   *
   * The executor slot wraps the whole generation, so the worker's events are
   * queued and drained by `streamFromProducer`: yielding while the slot is held
   * would let the consumer resume work that this engine still occupies the GPU
   * for.
   */
  function generate(
    request: FlowMdmGenerateRequest,
    options?: { signal?: AbortSignal },
  ): AsyncIterable<GenerateEvent<GeneratedMotion>> {
    return streamFromProducer<GeneratedMotion>(async (emit) => {
      return getGpuExecutor().run<GeneratedMotion>(
        FLOWMDM_MODEL_ID,
        GPU_PRIORITY.FLOWMDM_GENERATE,
        async (slot) => {
          let features: Float32Array | null = null

          for await (const event of getClient().generate(request, { signal: options?.signal })) {
            if (event.type === 'log') {
              emit({ type: 'progress', progress: { phase: 'inference', percent: -1, message: event.message } })
            }
            else if (event.type === 'progress') {
              emit({
                type: 'progress',
                progress: {
                  phase: 'inference',
                  // The caller supplied `numSteps`, so it is the denominator of its
                  // own progress report — the worker never has to tell it the total.
                  percent: Math.round((event.step / request.numSteps) * 100),
                  message: `DDIM step ${event.step}/${request.numSteps}`,
                },
              })
            }
            else {
              features = event.features
            }

            // Hand the slot over: a higher-priority unit waiting in the queue
            // runs between steps, then this resumes.
            await slot.yield()
          }

          if (!features)
            throw new Error('FlowMDM worker closed without producing motion features')

          return { features, seqLen: request.seqLen }
        },
        { signal: options?.signal },
      )
    })
  }

  function terminate(): void {
    client?.terminate()
    client = null
  }

  return {
    manifest: FLOWMDM_ENGINE_MANIFEST,
    generate,
    invoke: fromGenerate<'motion', FlowMdmGenerateRequest, GeneratedMotion, MotionClip>(generate),
    terminate,
  }
}

/** The process-wide FlowMDM engine; spawned on first use. */
export function getFlowMdmEngine(): FlowMdmEngine {
  globalEngine ??= createFlowMdmEngine()
  return globalEngine
}
