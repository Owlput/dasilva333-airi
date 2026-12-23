/**
 * MOSS TTS Web Worker entry point.
 * Speaks the Eventa inference contract for MOSS.
 * Last rebuilt: 2026-06-25T12:50:00Z
 */

import type { LoadModelRequest, LoadStreamItem, MossGenerateChunk, MossGenerateRequest } from '@proj-airi/inference-sdk/contract'

import { defineInvokeHandler, defineStreamInvokeHandler, toStreamHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { mossGenerateEvent, mossLoadEvent, mossUnloadEvent } from '@proj-airi/inference-sdk/contract'

import { createBrowserOnnxTtsRuntime } from './browser_onnx_runtime'

// Import NanoReaderBrowserModelStore onto globalThis
import './browser_model_store'
import './tokenizer_sandbox'

const { context } = createContext()

interface MossProgress {
  phase?: string
  fileCount?: number
  fileIndex?: number
  message?: string
  fileName?: string
}

interface MossAudioChunk {
  chunkData?: Float32Array[]
  sampleRate?: number
}

interface MossVoiceEntry {
  voice: string
  display_name: string
  group: string
  audio_file: string
  prompt_audio_codes: number[][]
}

interface MossSynthesizeOptions {
  text: string
  voiceName: string
  extraVoices: MossVoiceEntry[]
  sampleMode: string
  doSample: boolean
  streaming: boolean
  enableNormalizeTtsText: boolean
  enableWeTextProcessing: boolean
  voiceCloneMaxTextTokens: number
  onPreparedText: () => Promise<void>
  isCancelled: () => boolean
  onAudioChunk: (chunk: MossAudioChunk) => Promise<void>
}

interface MossRuntime {
  localPathRoot?: string
  codecMeta?: { codec_config?: { sample_rate?: number, channels?: number } } | null
  configure: (options: { modelPath: string, threadCount: number }) => Promise<void>
  ensureManifestLoaded: () => Promise<void>
  ensureSynthesisLoaded: () => Promise<void>
  ensureCodecEncodeLoaded: () => Promise<void>
  encodeReferenceAudioFromWaveform: (waveform: Float32Array, waveformLength: number, channels: number) => Promise<number[][]>
  synthesizeVoiceClone: (options: MossSynthesizeOptions) => Promise<unknown>
}

interface NanoReaderBrowserModelStore {
  ensureExternalBrowserOnnxModels: (options: {
    onProgress?: (progress: MossProgress) => void
    accessToken?: string
  }) => Promise<{ managedPath: string }>
}

let runtime: MossRuntime | null = null

defineStreamInvokeHandler(context, mossLoadEvent, toStreamHandler<LoadModelRequest, LoadStreamItem>(async ({ payload, emit, options }) => {
  const signal = options?.abortController?.signal
  const { hfToken } = payload

  const onProgress = (p: MossProgress) => {
    emit({
      kind: 'progress',
      payload: {
        phase: 'download',
        percent: p.fileCount
          ? Math.round(((p.fileIndex ?? 0) / p.fileCount) * 100)
          : 0,
        message: p.message || '',
        file: p.fileName || '',
        loaded: p.fileIndex ?? 0,
        total: p.fileCount ?? 0,
      },
    })
  }

  // Check if client aborted
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  // Ensure MOSS models are downloaded/available in OPFS
  const NanoReaderBrowserModelStore = (globalThis as typeof globalThis & {
    NanoReaderBrowserModelStore?: NanoReaderBrowserModelStore
  }).NanoReaderBrowserModelStore
  if (!NanoReaderBrowserModelStore)
    throw new Error('MOSS TTS worker: browser model store is unavailable')
  const modelSpec = await NanoReaderBrowserModelStore.ensureExternalBrowserOnnxModels({
    onProgress,
    accessToken: hfToken || '',
  })

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  // Initialize runtime
  if (!runtime) {
    runtime = createBrowserOnnxTtsRuntime({
      logger: (msg: string) => console.info('[MOSS Worker]', msg),
    }) as ReturnType<typeof createBrowserOnnxTtsRuntime> & MossRuntime
  }

  await runtime.configure({
    modelPath: modelSpec.managedPath,
    threadCount: 4, // default
  })

  await runtime.ensureManifestLoaded()
  await runtime.ensureSynthesisLoaded()
  await runtime.ensureCodecEncodeLoaded()

  emit({
    kind: 'ready',
    info: {
      device: 'wasm',
      metadata: {
        // Codec packing/detargeting is main-thread driven (AudioContext is not
        // available in a worker scope). The main thread needs the real codec
        // sample rate/channels to condition reference audio correctly.
        codecConfig: {
          sample_rate: runtime.codecMeta?.codec_config?.sample_rate ?? 16000,
          channels: runtime.codecMeta?.codec_config?.channels ?? 1,
        },
      },
    },
  })
}))

defineStreamInvokeHandler(context, mossGenerateEvent, toStreamHandler<MossGenerateRequest, MossGenerateChunk>(async ({ payload, emit, options }) => {
  if (!runtime) {
    throw new Error('MOSS TTS worker: No model loaded.')
  }

  const signal = options?.abortController?.signal
  const { text, voiceId, cpuThreads, attentionBackend: _attentionBackend, samplingMode, voiceCloneMaxTokens, promptAudioWaveform, promptAudioChannels, promptAudioCodes: cachedPromptAudioCodes } = payload
  console.info('[MOSS Worker] generate request:', {
    voiceId,
    hasWaveform: !!promptAudioWaveform,
    channels: promptAudioChannels,
    hasCachedCodes: !!cachedPromptAudioCodes,
  })

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  // Configure threads dynamically
  if (cpuThreads) {
    await runtime.configure({
      modelPath: runtime.localPathRoot || '',
      threadCount: cpuThreads,
    })
  }

  // Prepare extraVoices for custom voice clone
  const extraVoices: MossVoiceEntry[] = []
  let freshlyEncodedCodes: number[][] | undefined
  if (voiceId) {
    // NOTICE: Option 1 — raw reference bytes are decoded inside the runtime so the
    // OfflineAudioContext resampling + codec-config channel packing is the single
    // source of truth. Phase A preconditioning was applied in providers.ts before
    // these bytes were buffered. Phase B cache hits skip the codec encode entirely.
    if (cachedPromptAudioCodes && cachedPromptAudioCodes.length > 0) {
      console.info('[MOSS Worker] cache hit: using stored prompt_audio_codes, frames:', cachedPromptAudioCodes.length)
      extraVoices.push({
        voice: voiceId,
        display_name: voiceId,
        group: 'custom',
        audio_file: `${voiceId}.bin`,
        prompt_audio_codes: cachedPromptAudioCodes,
      })
    }
    else if (promptAudioWaveform && promptAudioWaveform.length > 0) {
      const waveformLength = Math.floor(promptAudioWaveform.length / (promptAudioChannels || 1))
      console.info('[MOSS Worker] cache miss: encoding planar waveform, frames:', waveformLength)
      await runtime.ensureCodecEncodeLoaded()
      const codes = await runtime.encodeReferenceAudioFromWaveform(
        promptAudioWaveform,
        waveformLength,
        promptAudioChannels || 1,
      )
      freshlyEncodedCodes = codes
      extraVoices.push({
        voice: voiceId,
        display_name: voiceId,
        group: 'custom',
        audio_file: `${voiceId}.bin`,
        prompt_audio_codes: codes,
      })
    }
  }

  await runtime.synthesizeVoiceClone({
    text,
    voiceName: voiceId,
    extraVoices,
    sampleMode: samplingMode,
    doSample: samplingMode === 'dynamic',
    streaming: false, // Generate full waveform then stream segments
    enableNormalizeTtsText: false, // done by Audio Studio / pipeline
    enableWeTextProcessing: false,
    voiceCloneMaxTextTokens: voiceCloneMaxTokens,
    onPreparedText: async () => {},
    isCancelled: () => signal?.aborted || false,
    onAudioChunk: async (chunk: MossAudioChunk) => {
      if (signal?.aborted)
        return
      if (chunk.chunkData && chunk.chunkData[0]) {
        emit({
          samples: chunk.chunkData[0],
          samplingRate: chunk.sampleRate || 16000,
        })
      }
    },
  })

  if (freshlyEncodedCodes && freshlyEncodedCodes.length > 0) {
    emit({
      samplingRate: 0,
      kind: 'prompt-audio-codes',
      promptAudioCodes: freshlyEncodedCodes,
    })
  }
}))

defineInvokeHandler(context, mossUnloadEvent, async () => {
  runtime = null
})
