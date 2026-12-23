/**
 * Main-thread provider for the FlowMDM worker: one prompt in, one motion artifact out.
 *
 * It runs at `GPU_PRIORITY.FLOWMDM_GENERATE`, hands the slot over at every step boundary, and
 * has no `activate` — the first invoke builds the ONNX session and there is no model to choose.
 */

import type { GenerateEvent, GenerateManifest, InferenceProvider, MotionClip } from '@proj-airi/inference-sdk/provider-contract'
import type { WorkerClient } from '@proj-airi/worker-sdk/client'

import type { FlowMdmGenerateRequest } from './contract'

import { getGpuExecutor } from '@proj-airi/inference-sdk/coordinator'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { fromGenerate, INFERENCE_PROVIDER_CONTRACT_VERSION, streamFromProducer } from '@proj-airi/inference-sdk/provider-contract'
import { createWorkerClient } from '@proj-airi/worker-sdk/client'
import { createEventaClientTransport } from '@proj-airi/worker-sdk/transport/eventa-main'

import { flowMdmContract } from './contract'

/** Model id used for the GPU slot and, later, the VRAM ledger. */
export const FLOWMDM_MODEL_ID = 'flowmdm'

/** Caller default for `numSteps`; re-exported from `@proj-airi/inference-sdk/constants`. */
export { DEFAULT_FLOWMDM_STEPS } from '@proj-airi/inference-sdk/constants'

/** The artifact: HumanML3D features for `seqLen` frames, plus the frame count. */
export interface GeneratedMotion {
  features: Float32Array
  seqLen: number
}

/** What FlowMDM declares: `progressive` — the DDIM loop refines one answer, superseding earlier steps. */
export const FLOWMDM_PROVIDER_MANIFEST: GenerateManifest = {
  id: 'flowmdm',
  kind: 'generate',
  name: 'FlowMDM Text-to-Motion',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'motion',
  shape: 'progressive',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { webgpu: true, worker: true },
}

/** The provider's one call: a request in, the motion stream out — `MotionClip` is `GeneratedMotion`. */
export interface FlowMdmProvider extends InferenceProvider<'motion', FlowMdmGenerateRequest> {
  /** Terminate the worker; the next `invoke` spawns a fresh one. */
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

let globalProvider: FlowMdmProvider | null = null

export function createFlowMdmProvider(): FlowMdmProvider {
  /** Stream the worker's stages as contract events, queued and drained by `streamFromProducer`. */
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
              emit({
                type: 'progress',
                progress: { phase: 'inference', percent: -1, message: event.message },
              })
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
    manifest: FLOWMDM_PROVIDER_MANIFEST,
    invoke: fromGenerate<'motion', FlowMdmGenerateRequest, GeneratedMotion, MotionClip>(generate),
    terminate,
  }
}

/** The process-wide FlowMDM provider; spawned on first use. */
export function getFlowMdmProvider(): FlowMdmProvider {
  globalProvider ??= createFlowMdmProvider()
  return globalProvider
}
