import { errorMessageFrom } from '@moeru/std'

import * as ort from '@proj-airi/onnx-runner'

import { alphasCumprod } from './constants'

// The denoiser session is created below on first use; point the runtime at the
// bundled artifacts before that happens.
ort.configureOrt()

let sessionPromise: Promise<ort.InferenceSession | null> | null = null

const MODEL_URL = 'https://huggingface.co/dasilva333/flowmdm-onnx/resolve/main/flow_mdm.onnx'

export async function getDenoisingSession(onLog?: (msg: string) => void): Promise<ort.InferenceSession | null> {
  if (sessionPromise)
    return sessionPromise

  sessionPromise = (async () => {
    onLog?.('Loading ONNX motion denoiser model (dasilva333/flowmdm-onnx)...')
    try {
      if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
        onLog?.('WebGPU detected. Attempting ONNX WebGPU execution provider...')
        try {
          const session = await ort.InferenceSession.create(MODEL_URL, {
            executionProviders: ['webgpu'],
          })
          onLog?.('ONNX Inference Session initialized with WebGPU.')
          return session
        }
        catch (gpuErr: unknown) {
          onLog?.(`[WARN] WebGPU EP failed (${errorMessageFrom(gpuErr) ?? String(gpuErr)}). Retrying with WASM...`)
        }
      }

      onLog?.('Initializing ONNX Inference Session with WASM execution provider...')
      const session = await ort.InferenceSession.create(MODEL_URL, {
        executionProviders: ['wasm'],
      })
      onLog?.('ONNX Inference Session initialized with WASM.')
      return session
    }
    catch (err: unknown) {
      onLog?.(`[WARN] ONNX model load failed: ${errorMessageFrom(err) || String(err)}`)
      sessionPromise = null
      return null
    }
  })()

  return sessionPromise
}

/** One DDIM step finished. */
export interface DdimProgress {
  type: 'progress'
  step: number
  timestep: number
}

/** The finished motion array: `seqLen` frames of 263 HumanML3D features. */
export interface DdimResult {
  type: 'result'
  features: Float32Array
}

export type DdimEvent = DdimProgress | DdimResult

/**
 * The denoising loop, as an async generator.
 *
 * Yielding instead of calling back is what lets this work cooperate: the caller
 * receives every step boundary, can forward it as progress, and can stop the run
 * by closing the iterator — which is observed at the next `yield`, not after the
 * last step. The last value is a `result`, so there is no out-of-band return
 * for the caller to plumb through.
 *
 * `numSteps` is a parameter rather than a constant here: it is the caller's
 * hyperparameter, and the caller has to know it to describe progress.
 */
export async function* runDdimLoop(
  session: ort.InferenceSession | null,
  clipEmbedding: Float32Array,
  seqLen: number,
  numSteps: number,
): AsyncGenerator<DdimEvent> {
  const inputDim = 263

  // Initialize x from standard normal distribution N(0, 1)
  const x = new Float32Array(seqLen * 1 * inputDim)
  for (let i = 0; i < x.length; i++) {
    x[i] = Math.sqrt(-2.0 * Math.log(1.0 - Math.random())) * Math.cos(2.0 * Math.PI * Math.random())
  }

  // Timesteps linearly spaced from 999 down to 0, interpolated over the count the
  // caller asked for.
  const timesteps: number[] = []
  for (let i = 0; i < numSteps; i++) {
    timesteps.push(Math.round(999 - i * (999 / (numSteps - 1))))
  }

  for (let step = 0; step < numSteps; step++) {
    const tVal = timesteps[step]
    const sVal = (step === numSteps - 1)
      ? 0
      : timesteps[step + 1]

    if (session) {
      const motionTensor = new ort.Tensor('float32', x, [1, inputDim, 1, seqLen])
      const timestepTensor = new ort.Tensor('int64', new BigInt64Array([
        BigInt(tVal),
      ]), [1])
      const clipTensor = new ort.Tensor('float32', clipEmbedding, [1, 512])
      const scaleTensor = new ort.Tensor('float32', new Float32Array([2.5]), [1])

      const feeds: Record<string, ort.Tensor> = {
        noisy_motion: motionTensor,
        timestep: timestepTensor,
        clip_embedding: clipTensor,
        guidance_scale: scaleTensor,
      }

      const results = await session.run(feeds)
      const predXStart = results.denoised_motion.data as Float32Array

      // DDIM Update step equation:
      // eps_t = (x_t - sqrt(alpha_t) * x_0) / sqrt(1 - alpha_t)
      // x_s = sqrt(alpha_s) * x_0 + sqrt(1 - alpha_s) * eps_t
      const alphaT = alphasCumprod[tVal]
      const alphaS = alphasCumprod[sVal]

      const sqrtAlphaT = Math.sqrt(alphaT)
      const sqrtAlphaS = Math.sqrt(alphaS)
      const sqrtOneMinusAlphaT = Math.sqrt(1.0 - alphaT)
      const sqrtOneMinusAlphaS = Math.sqrt(1.0 - alphaS)

      for (let i = 0; i < x.length; i++) {
        const xt = x[i]
        const x0 = predXStart[i]
        const eps = (xt - sqrtAlphaT * x0) / sqrtOneMinusAlphaT
        x[i] = sqrtAlphaS * x0 + sqrtOneMinusAlphaS * eps
      }
    }
    else {
      // Fallback generator step when session is unavailable
      await new Promise(resolve => setTimeout(resolve, 5))
    }

    yield { type: 'progress', step: step + 1, timestep: tVal }

    // A turn of the event loop between steps. Everything outside this loop — the
    // stream consumer, a cancellation, the GPU slot's preemption check — runs
    // while we are parked here, so this is what makes the loop interruptible.
    await new Promise(resolve => setTimeout(resolve, 0))
  }

  yield { type: 'result', features: x }
}
