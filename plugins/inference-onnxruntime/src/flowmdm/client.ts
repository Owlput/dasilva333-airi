/**
 * Main-thread client for the FlowMDM worker.
 *
 * The worker entry is spawned here with `new Worker(new URL('./worker.ts',
 * import.meta.url))`, so the app never learns an engine's script location: it
 * calls `generateMotion()` and gets features back.
 *
 * Two things this layer owns that the worker must not:
 * - **The GPU slot.** Text-to-motion is user-initiated but never in a
 *   conversation's latency path, so it runs at `GPU_PRIORITY.FLOWMDM_GENERATE`
 *   and hands the slot over at every step boundary — a queued TTS or vision unit
 *   is not stuck behind fifty diffusion steps.
 * - **Cancellation.** The caller's signal reaches the worker through the
 *   transport, which aborts the handler's context; the loop stops at its next
 *   step instead of running to completion invisibly.
 */

import type { WorkerClient } from '@proj-airi/worker-sdk/client'

import type { FlowMdmGenerateRequest } from './contract'

import { getGpuExecutor } from '@proj-airi/inference-sdk/coordinator'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createWorkerClient } from '@proj-airi/worker-sdk/client'
import { createEventaClientTransport } from '@proj-airi/worker-sdk/transport/eventa-main'

import { flowMdmContract } from './contract'

/** Model id used for the GPU slot and, later, the VRAM ledger. */
export const FLOWMDM_MODEL_ID = 'flowmdm'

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

export interface GenerateMotionOptions {
  prompt: string
  /** HumanML3D frame count. Defaults to 60. */
  seqLen?: number
  onProgress?: (step: number, total: number) => void
  onLog?: (message: string) => void
  /** Cancels generation; observed by the worker at the next step boundary. */
  signal?: AbortSignal
}

export interface GeneratedMotion {
  features: Float32Array
  seqLen: number
}

/**
 * Run the full pipeline (CLIP → ONNX denoising) in the worker.
 *
 * Returns the HumanML3D feature array; converting it to VRMA stays on the main
 * thread, where `exportFlowMDMToVRMA` is pure CPU work over ~63 KB.
 */
export async function generateMotion(options: GenerateMotionOptions): Promise<GeneratedMotion> {
  const seqLen = options.seqLen ?? 60
  const request: FlowMdmGenerateRequest = { prompt: options.prompt, seqLen }

  return getGpuExecutor().run<GeneratedMotion>(
    FLOWMDM_MODEL_ID,
    GPU_PRIORITY.FLOWMDM_GENERATE,
    async (slot) => {
      let features: Float32Array | null = null

      for await (const event of getClient().generate(request, { signal: options.signal })) {
        if (event.type === 'log')
          options.onLog?.(event.message)
        else if (event.type === 'progress')
          options.onProgress?.(event.step, event.total)
        else
          features = event.features

        // Hand the slot over: a higher-priority unit waiting in the queue runs
        // between steps, then this resumes.
        await slot.yield()
      }

      if (!features)
        throw new Error('FlowMDM worker closed without producing motion features')

      return { features, seqLen }
    },
    { signal: options.signal },
  )
}
