import type { PreTrainedModel } from '@huggingface/transformers'
/**
 * Voice Activity Detection (VAD) Web Worker.
 *
 * Runs the Xenova/Silero-VAD model inference off the main thread.
 * Uses the unified inference protocol from protocol.ts.
 */
import type {
  ErrorResponse,
  InferenceResultResponse,
  LoadModelRequest,
  ModelReadyResponse,
  ProgressResponse,
  RunInferenceRequest,
  WorkerInboundMessage,
} from '@proj-airi/inference-sdk/protocol'
import type { VADInput, VADOutput } from '@proj-airi/inference-sdk/providers/vad'

import { AutoModel, env, PretrainedConfig, Tensor } from '@huggingface/transformers'
import { errorMessageFrom } from '@moeru/std'
import { resolveInferenceDevice } from '@proj-airi/inference-sdk/hardware'
import { behaviorOf, classifyError } from '@proj-airi/inference-sdk/protocol'
import { configureOrt } from '@proj-airi/onnx-runner'

// Bundled ONNX artifacts, replacing the CDN wasm paths transformers sets for
// itself at import time.
configureOrt()

// ---------------------------------------------------------------------------
// Inference-specific input/output types
// ---------------------------------------------------------------------------

// Shapes shared with the main-thread adapter; the declaration lives in the SDK.
export type { VADInput, VADOutput } from '@proj-airi/inference-sdk/providers/vad'

// ---------------------------------------------------------------------------
// Model and State singletons
// ---------------------------------------------------------------------------

let model: PreTrainedModel | null = null
let state: Tensor | null = null
let sampleRateTensor: Tensor | null = null
let currentSampleRate: number = 16000

const MODEL_ID = 'onnx-community/silero-vad'

function sendProgress(requestId: string, percent: number, message?: string): void {
  const msg: ProgressResponse = {
    type: 'progress',
    requestId,
    payload: {
      phase: 'download',
      percent,
      message,
    },
  }
  globalThis.postMessage(msg)
}

function sendError(requestId: string, error: unknown, phase?: 'load' | 'inference'): void {
  const message = errorMessageFrom(error) ?? (String(error))
  const code = classifyError(error, phase)
  const msg: ErrorResponse = {
    type: 'error',
    requestId,
    payload: {
      behavior: behaviorOf(code),
      code,
      message,
    },
  }
  globalThis.postMessage(msg)
}

// Cancellation tracking
const cancelledRequestIds = new Set<string>()

function markCancelled(targetRequestId: string): void {
  cancelledRequestIds.add(targetRequestId)
  const msg: ErrorResponse = {
    type: 'error',
    requestId: targetRequestId,
    payload: {
      behavior: 'cancel',
      code: 'CANCELLED',
      message: 'Operation cancelled by caller',
    },
  }
  globalThis.postMessage(msg)
}

function isCancelled(requestId: string): boolean {
  return cancelledRequestIds.has(requestId)
}

function clearCancelled(requestId: string): void {
  cancelledRequestIds.delete(requestId)
}

let resolvedDevice: 'webgpu' | 'wasm' | 'cpu' = 'wasm' // Silero VAD usually runs beautifully on WASM/CPU due to low compute requirement

async function loadModel(request: LoadModelRequest): Promise<void> {
  const { requestId } = request

  try {
    if (model) {
      if (isCancelled(requestId)) {
        clearCancelled(requestId)
        return
      }
      const ready: ModelReadyResponse = {
        type: 'model-ready',
        requestId,
        modelId: MODEL_ID,
        device: resolvedDevice,
      }
      globalThis.postMessage(ready)
      return
    }

    const negotiated = await resolveInferenceDevice(request.device ?? 'wasm')
    if (negotiated.downgraded)
      console.warn('[VAD Worker] WebGPU not available, falling back to WASM')
    const device = negotiated.device
    resolvedDevice = device

    env.backends.onnx.logLevel = 'error'
    env.backends.onnx.wasm!.proxy = false

    // Initialize state tensors
    state = new Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128])
    sampleRateTensor = new Tensor('int64', [currentSampleRate], [])

    model = await AutoModel.from_pretrained(MODEL_ID, {
      device,
      config: new PretrainedConfig({ model_type: 'custom' }),
      dtype: 'fp32', // Use full precision for Silero VAD stability
      progress_callback: (progress) => {
        if (progress.status === 'progress' || progress.status === 'progress_total')
          sendProgress(requestId, progress.progress ?? -1, progress.status)
        else
          sendProgress(requestId, -1, progress.status)
      },
    })

    if (isCancelled(requestId)) {
      clearCancelled(requestId)
      return
    }

    const ready: ModelReadyResponse = {
      type: 'model-ready',
      requestId,
      modelId: MODEL_ID,
      device: resolvedDevice,
    }
    globalThis.postMessage(ready)
  }
  catch (error) {
    if (isCancelled(requestId))
      clearCancelled(requestId)
    else
      sendError(requestId, error, 'load')
  }
}

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

async function runInference(request: RunInferenceRequest<VADInput>): Promise<void> {
  const { requestId, input } = request
  const { buffer, sampleRate } = input

  try {
    if (!model || !state || !sampleRateTensor) {
      throw new Error('Model not loaded. Send load-model first.')
    }

    // Dynamic sample rate update
    if (sampleRate !== currentSampleRate) {
      currentSampleRate = sampleRate
      sampleRateTensor = new Tensor('int64', [currentSampleRate], [])
    }

    const inputTensor = new Tensor('float32', buffer, [1, buffer.length])

    const { stateN, output } = await model({
      input: inputTensor,
      sr: sampleRateTensor,
      state,
    })

    // Update LSTM state
    state = stateN
    const speechProb = output.data[0]

    if (isCancelled(requestId)) {
      clearCancelled(requestId)
      return
    }

    const result: InferenceResultResponse<VADOutput> = {
      type: 'inference-result',
      requestId,
      output: { speechProb },
    }
    globalThis.postMessage(result)
  }
  catch (error) {
    if (isCancelled(requestId))
      clearCancelled(requestId)
    else
      sendError(requestId, error, 'inference')
  }
}

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------

globalThis.addEventListener('message', async (event: MessageEvent<WorkerInboundMessage<VADInput>>) => {
  const message = event.data

  switch (message.type) {
    case 'load-model':
      await loadModel(message)
      break
    case 'run-inference':
      await runInference(message as RunInferenceRequest<VADInput>)
      break
    case 'unload-model':
      model = null
      state = null
      sampleRateTensor = null
      globalThis.postMessage({ type: 'model-unloaded', requestId: message.requestId })
      break
    case 'cancel':
      markCancelled(message.targetRequestId)
      break
  }
})
