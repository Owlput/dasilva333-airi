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
 *   is not stuck behind fifty diffusion steps.
 * - **Cancellation.** The caller's signal reaches the worker through the
 *   transport, which aborts the handler's context; the loop stops at its next
 *   step instead of running to completion invisibly.
 *
 * There is no `activate`: the first generate builds the ONNX session, and there
 * is no model id to choose — this worker runs exactly one pipeline.
 */

import type { GenerateEngine, GenerateEvent, GenerateManifest } from '@proj-airi/inference-sdk/engine-contract'
import type { WorkerClient } from '@proj-airi/worker-sdk/client'

import type { FlowMdmGenerateRequest } from './contract'

import { getGpuExecutor } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createWorkerClient } from '@proj-airi/worker-sdk/client'
import { createEventaClientTransport } from '@proj-airi/worker-sdk/transport/eventa-main'

import { flowMdmContract } from './contract'

/** Model id used for the GPU slot and, later, the VRAM ledger. */
export const FLOWMDM_MODEL_ID = 'flowmdm'

/** The artifact: HumanML3D features for `seqLen` frames, plus the frame count. */
export interface GeneratedMotion {
  features: Float32Array
  seqLen: number
}

/**
 * What FlowMDM declares before any of its code runs.
 *
 * `shape` is `progressive`: the 50-step DDIM loop refines one answer and earlier
 * steps are superseded, which is exactly what the shape axis means — the caller
 * wants to watch it converge (and to stop it), not to consume each step.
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
}

export interface FlowMdmEngine extends GenerateEngine<FlowMdmGenerateRequest, GeneratedMotion> {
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
   * pushed into a queue and drained by the async generator: yielding while the
   * slot is held would let the consumer resume work that this engine still
   * occupies the GPU for.
   */
  async function* generate(
    request: FlowMdmGenerateRequest,
    options?: { signal?: AbortSignal },
  ): AsyncIterable<GenerateEvent<GeneratedMotion>> {
    const queue: GenerateEvent<GeneratedMotion>[] = []
    let notify: (() => void) | null = null
    let finished = false
    let failure: unknown = null

    // Waking through a local keeps the closure's narrowing out of it: `notify` is
    // assigned both here and in the generator body below.
    const wake = () => {
      const resume = notify
      notify = null
      resume?.()
    }

    const push = (event: GenerateEvent<GeneratedMotion>) => {
      queue.push(event)
      wake()
    }

    const task = (async () => {
      try {
        const value = await getGpuExecutor().run<GeneratedMotion>(
          FLOWMDM_MODEL_ID,
          GPU_PRIORITY.FLOWMDM_GENERATE,
          async (slot) => {
            let features: Float32Array | null = null

            for await (const event of getClient().generate(request, { signal: options?.signal })) {
              if (event.type === 'log') {
                push({ type: 'progress', progress: { phase: 'inference', percent: -1, message: event.message } })
              }
              else if (event.type === 'progress') {
                push({
                  type: 'progress',
                  progress: {
                    phase: 'inference',
                    percent: Math.round((event.step / event.total) * 100),
                    message: `DDIM step ${event.step}/${event.total}`,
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

        push({ type: 'result', value })
      }
      catch (error) {
        failure = error
      }
      finally {
        finished = true
        wake()
      }
    })()

    while (true) {
      while (queue.length > 0)
        yield queue.shift()!
      if (finished)
        break
      await new Promise<void>((resolve) => {
        notify = resolve
      })
    }
    await task
    if (failure)
      yield { type: 'error', error: toContractFailure(failure, 'inference') }
  }

  function terminate(): void {
    client?.terminate()
    client = null
  }

  return {
    manifest: FLOWMDM_ENGINE_MANIFEST,
    generate,
    terminate,
  }
}

/** The process-wide FlowMDM engine; spawned on first use. */
export function getFlowMdmEngine(): FlowMdmEngine {
  globalEngine ??= createFlowMdmEngine()
  return globalEngine
}
