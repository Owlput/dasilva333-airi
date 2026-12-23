/**
 * Whisper ASR Web Worker entry point.
 *
 * Speaks the Eventa inference contract (see `@proj-airi/inference-sdk/contract`).
 * Load is a server-streaming invoke (progress chunks then a terminal `ready`);
 * transcribe is a server-streaming invoke that emits per-token progress updates
 * before the final decoded text.
 */

import type {
  ModelOutput,
  PreTrainedModel,
  PreTrainedTokenizer,
  Processor,
  ProgressCallback,
  Tensor,
} from '@huggingface/transformers'
import type { InferenceDevice, LoadModelRequest, LoadStreamItem, WhisperTranscribeItem, WhisperTranscribeRequest } from '@proj-airi/inference-sdk/contract'

import {
  AutoProcessor,
  AutoTokenizer,
  env,
  full,
  TextStreamer,
  WhisperForConditionalGeneration,
} from '@huggingface/transformers'
import { defineInvokeHandler, defineStreamInvokeHandler, toStreamHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { errorMessageFrom } from '@moeru/std'
import { MODEL_IDS } from '@proj-airi/inference-sdk/constants'
import {
  whisperLoadEvent,
  whisperTranscribeEvent,
  whisperUnloadEvent,
} from '@proj-airi/inference-sdk/contract'
import { resolveInferenceDevice } from '@proj-airi/inference-sdk/hardware'
import { configureOrt } from '@proj-airi/onnx-runner'

// Bundled ONNX artifacts, replacing the CDN wasm paths transformers sets for
// itself at import time.
configureOrt()

// Initialize HuggingFace environment
env.allowLocalModels = false
env.useBrowserCache = true
env.backends.onnx.logLevel = 'error'

const { context } = createContext()

export interface WhisperInput {
  /** @deprecated Use audioFloat32 instead */
  audio?: string
  audioFloat32?: Float32Array
  language: string
}

export interface WhisperOutput {
  text: string[]
}

/** Streaming update sent during transcription as a progress message */
export interface WhisperStreamUpdate {
  output: ModelOutput | Tensor
  tps?: number
  numTokens: number
}

const MAX_NEW_TOKENS = 448
const MODEL_ID = MODEL_IDS.WHISPER

// Whisper's encoder consumes a fixed-size log-mel spectrogram: 30 s of audio at
// 100 frames/s = 3000 frames. The time axis is static in the ONNX graph, so any
// input with a different frame count is rejected by OrtRun — warm-up must use
// this exact length (see the warm-up NOTICE).
const WHISPER_N_FRAMES = 3000

/**
 * Mel-filterbank bin count for a Whisper model. large-v3 and large-v3-turbo use
 * 128 bins; every earlier/smaller size (tiny/base/small/medium/large-v1·v2) uses
 * 80. The warm-up dummy input must match this, or OrtRun rejects the encoder input.
 */
function whisperMelBins(modelId: string): number {
  return modelId.includes('large-v3')
    ? 128
    : 80
}

let resolvedDevice: 'webgpu' | 'wasm' | 'cpu' = 'webgpu'

let loadedModelId: string | null = null
let tokenizerPromise: Promise<PreTrainedTokenizer> | undefined
let processorPromise: Promise<Processor> | undefined
let modelPromise: Promise<PreTrainedModel> | undefined

async function getWhisperPipelineInstance(
  progress_callback?: ProgressCallback,
  device: 'webgpu' | 'wasm' | 'cpu' = 'webgpu',
  // Default to the currently-loaded model so transcribe (which calls without a
  // model id) reuses what load() initialized, falling back to the built-in default.
  modelId: string = loadedModelId ?? MODEL_ID,
) {
  // Switching models: drop the cached singletons so they re-instantiate for the
  // new repo (downloads are still served from the browser cache when present).
  if (loadedModelId != null && loadedModelId !== modelId) {
    tokenizerPromise = undefined
    processorPromise = undefined
    modelPromise = undefined
  }
  loadedModelId = modelId

  const negotiated = await resolveInferenceDevice(device)
  if (negotiated.downgraded)
    console.warn('[Whisper Worker] WebGPU not available, falling back to WASM')
  const actualDevice = negotiated.device
  resolvedDevice = actualDevice

  tokenizerPromise ??= AutoTokenizer.from_pretrained(modelId, {
    progress_callback,
  })

  processorPromise ??= AutoProcessor.from_pretrained(modelId, {
    progress_callback,
  })

  // NOTICE: fp16 encoder may fail on some devices/browsers. Fall back to fp32
  // if the initial load fails. Decoder fp16 is known broken (see Issue #989).
  // https://github.com/huggingface/transformers.js/issues/989
  modelPromise ??= (async () => {
    try {
      return await WhisperForConditionalGeneration.from_pretrained(modelId, {
        dtype: {
          encoder_model: 'fp16',
          decoder_model_merged: 'q4',
        },
        device: actualDevice,
        progress_callback,
      })
    }
    catch (error) {
      console.warn(
        '[Whisper Worker] fp16 encoder failed, falling back to fp32:',
        errorMessageFrom(error) ?? 'unknown error',
      )
      return await WhisperForConditionalGeneration.from_pretrained(modelId, {
        dtype: {
          encoder_model: 'fp32',
          decoder_model_merged: 'q4',
        },
        device: actualDevice,
        progress_callback,
      })
    }
  })()

  return Promise.all([tokenizerPromise, processorPromise, modelPromise])
}

/**
 * Convert base64-encoded WAV audio to Float32Array features.
 * @deprecated Prefer sending Float32Array directly via transferable for zero-copy.
 */
async function base64ToFeatures(base64Audio: string): Promise<Float32Array> {
  const binaryString = atob(base64Audio)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }

  const samples = new Int16Array(bytes.buffer.slice(44))
  const audio = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    audio[i] = samples[i] / 32768.0
  }

  return audio
}

defineStreamInvokeHandler(context, whisperLoadEvent, toStreamHandler<LoadModelRequest, LoadStreamItem>(async ({ payload, emit }) => {
  const { device, hfToken } = payload

  if (hfToken) {
    env.fetch = (url: string | URL, fetchOptions?: RequestInit) => {
      return fetch(url, {
        ...fetchOptions,
        headers: {
          ...fetchOptions?.headers,
          Authorization: `Bearer ${hfToken}`,
        },
      })
    }
  }
  const modelId = payload.model ?? MODEL_ID

  emit({
    kind: 'progress',
    payload: { phase: 'download', percent: -1, message: 'Loading model...' },
  })

  const [_tokenizer, _processor, model] = await getWhisperPipelineInstance((x) => {
    if (x.status === 'progress') {
      emit({
        kind: 'progress',
        payload: {
          phase: 'download',
          percent: x.progress != null
            ? Math.round(x.progress)
            : -1,
          file: x.file,
          loaded: x.loaded,
          total: x.total,
        },
      })
    }
    else if (x.status === 'initiate') {
      emit({
        kind: 'progress',
        payload: {
          phase: 'download',
          percent: 0,
          message: `Loading ${x.file}`,
          file: x.file,
        },
      })
    }
  }, device, modelId)

  emit({
    kind: 'progress',
    payload: { phase: 'warmup', percent: -1, message: 'Compiling shaders and warming up model...' },
  })

  // Warm up the encoder so WebGPU shaders compile before the first transcription;
  // failures are ignored.
  //
  // NOTICE: The encoder input is fixed at [n_mels, 3000] (n_mels 128 for
  // large-v3, else 80). ORT rejected the old [1, 128, 1] warm-up: 1 != 3000.
  // Keep this fixed shape; the ONNX graph is static.
  try {
    await model.generate({
      input_features: full([
        1,
        whisperMelBins(modelId),
        WHISPER_N_FRAMES,
      ], 0.0),
      max_new_tokens: 1,
    } as Record<string, unknown>)
  }
  catch (error) {
    console.warn(
      '[Whisper Worker] Warm-up generate failed; continuing without shader pre-compilation:',
      errorMessageFrom(error) ?? 'unknown error',
    )
  }

  emit({
    kind: 'ready',
    info: {
      device: resolvedDevice as InferenceDevice,
      metadata: { model: modelId },
    },
  })
}))

let processing = false

defineStreamInvokeHandler(context, whisperTranscribeEvent, toStreamHandler<WhisperTranscribeRequest, WhisperTranscribeItem>(async ({ payload, emit }) => {
  if (processing)
    throw new Error('Worker is busy processing another request')
  processing = true

  try {
    emit({
      kind: 'progress',
      payload: { phase: 'inference', percent: 0, message: 'Starting transcription...' },
    })

    const audioData = payload.audioFloat32 ?? await base64ToFeatures(payload.audio!)
    const [tokenizer, processor, model] = await getWhisperPipelineInstance()

    let startTime: number | undefined
    let numTokens = 0
    const callback_function = (output: ModelOutput | Tensor) => {
      startTime ??= performance.now()

      let tps: number | undefined
      if (numTokens++ > 0) {
        tps = numTokens / (performance.now() - startTime!) * 1000
      }

      emit({
        kind: 'progress',
        payload: {
          phase: 'inference',
          percent: -1,
          output,
          tps,
          numTokens,
        },
      })
    }

    const streamer = new TextStreamer(tokenizer, {
      skip_prompt: true,
      decode_kwargs: { skip_special_tokens: true },
      callback_function,
    })

    const inputs = await processor(audioData)

    const isEnglishOnly = loadedModelId
      ? loadedModelId.endsWith('.en')
      : false

    const generateOptions: Parameters<PreTrainedModel['generate']>[0] = {
      ...inputs,
      max_new_tokens: MAX_NEW_TOKENS,
      return_timestamps: false,
      streamer,
    }

    if (!isEnglishOnly && payload.language) {
      generateOptions.language = payload.language
    }

    const outputs = await model.generate(generateOptions)

    const outputText = tokenizer.batch_decode(outputs as Tensor, { skip_special_tokens: true })

    emit({ kind: 'result', text: outputText })
  }
  finally {
    processing = false
  }
}))

defineInvokeHandler(context, whisperUnloadEvent, () => {
  // Whisper uses singleton pattern — can't fully unload, but acknowledge.
})
