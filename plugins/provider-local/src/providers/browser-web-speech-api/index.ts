import type { TranscriptionProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { StreamTranscriptionDelta, StreamTranscriptionResult } from '@xsai/stream-transcription'

import type { ModelInfo } from '../../types'

import { isStageTamagotchi } from '@proj-airi/stage-shared'
import { z } from 'zod'

import { defineProvider } from '../registry'

// NOTICE: Copied/adapted from @xsai/stream-transcription delayed promise helper.
// Ref: @xsai/stream-transcription@0.4.0-beta.8 (dist/index.js DelayedPromise usage).
function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  let _isResolved = false
  let _isRejected = false
  const promise = new Promise<T>((res, rej) => {
    resolve = (value) => {
      _isResolved = true
      res(value)
    }
    reject = (reason) => {
      _isRejected = true
      rej(reason)
    }
  })

  return {
    promise,
    resolve,
    reject,
    get isResolved() { return _isResolved },
    get isRejected() { return _isRejected },
    set isResolved(value: boolean) { _isResolved = value },
    set isRejected(value: boolean) { _isRejected = value },
  }
}

export interface WebSpeechAPIExtraOptions {
  language?: string
  continuous?: boolean
  interimResults?: boolean
  maxAlternatives?: number
  abortSignal?: AbortSignal
  onError?: (errorMessage: string) => void
}

const browserWebSpeechAPIConfigSchema = z.object({
  language: z
    .string()
    .optional()
    .default('en-US'),
  continuous: z
    .boolean()
    .optional()
    .default(true),
  interimResults: z
    .boolean()
    .optional()
    .default(true),
  maxAlternatives: z
    .number()
    .optional()
    .default(1),
})

type BrowserWebSpeechAPIConfig = z.input<typeof browserWebSpeechAPIConfigSchema>

/**
 * Whether this realm exposes the Web Speech API's speech recognition entry point.
 *
 * The API is a browser global, so absence here means "no implementation to talk to",
 * not "not configured" — there is no server-side or Electron fallback.
 */
function hasSpeechRecognition(): boolean {
  return typeof window !== 'undefined'
    && ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)
}

/**
 * Web Speech API Speech Recognition provider
 *
 * This is a free, browser-native STT solution that requires no API keys.
 * Available in Chrome, Edge, Safari, and other Chromium-based browsers.
 *
 * Limitations:
 * - Only works in browser contexts (Electron renderer, web browsers)
 * - Requires user permission for microphone access
 * - Language support depends on browser implementation
 * - Not available in Node.js or Tauri main process
 */
export function createWebSpeechAPIProvider(): TranscriptionProviderWithExtraOptions<string, WebSpeechAPIExtraOptions> {
  // Check if Web Speech API is available
  if (!hasSpeechRecognition()) {
    throw new Error('Web Speech API is not available in this environment. It requires a browser context with SpeechRecognition support (Chrome, Edge, Safari).')
  }

  const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition

  return {
    transcription: (model: string, extraOptions?: WebSpeechAPIExtraOptions) => {
      return {
        baseURL: 'about:blank', // Web Speech API doesn't use HTTP endpoints
        model: model || 'web-speech-api',
        fetch: async (_request: RequestInfo | URL, _init?: RequestInit) => {
          // Web Speech API does not support file-based transcription - it only supports live streaming
          // Check if a file is provided in the request body and reject it
          if (_init?.body) {
            // If body is FormData, it likely contains a file
            // If body is a Blob/File, it's definitely a file
            const body = _init.body
            if (body instanceof FormData || body instanceof Blob || body instanceof File) {
              const error = new Error('Web Speech API does not support file-based transcription. It only supports live streaming from a MediaStream. Please use the streaming transcription API or select a different provider that supports file-based transcription.')
              throw error
            }
          }

          const deferredText = createDeferred<string>()
          let fullText = ''
          let textStreamCtrl: ReadableStreamDefaultController<string> | undefined

          const textStream = new ReadableStream<string>({
            start(controller) {
              textStreamCtrl = controller
            },
          })

          const recognition = new SpeechRecognition()
          recognition.lang = extraOptions?.language || 'en-US'
          recognition.continuous = extraOptions?.continuous ?? true
          recognition.interimResults = extraOptions?.interimResults ?? true
          recognition.maxAlternatives = extraOptions?.maxAlternatives ?? 1

          recognition.onresult = (event: any) => {
            let finalTranscript = ''
            let interimTranscript = ''

            for (let i = event.resultIndex; i < event.results.length; i++) {
              const transcript = event.results[i][0].transcript
              if (event.results[i].isFinal) {
                finalTranscript += transcript
              }
              else {
                interimTranscript += transcript
              }
            }

            // Emit final or interim results as deltas
            if (finalTranscript) {
              fullText += finalTranscript
              textStreamCtrl?.enqueue(finalTranscript)
            }
            else if (interimTranscript) {
              textStreamCtrl?.enqueue(interimTranscript)
            }
          }

          recognition.onerror = (event: any) => {
            const error = new Error(`Speech recognition error: ${event.error}`)
            textStreamCtrl?.error(error)
            deferredText.reject(error)
            deferredText.isRejected = true
          }

          recognition.onend = () => {
            textStreamCtrl?.close()
            if (!deferredText.isResolved && !deferredText.isRejected) {
              deferredText.resolve(fullText)
              deferredText.isResolved = true
            }
          }

          // Handle abort signal
          if (extraOptions?.abortSignal) {
            extraOptions.abortSignal.addEventListener('abort', () => {
              recognition.stop()
              const error = new DOMException('Aborted', 'AbortError')
              textStreamCtrl?.error(error)
              deferredText.reject(error)
              deferredText.isRejected = true
            })
          }

          // Start recognition
          recognition.start()

          return textStream as unknown as Response
        },
      }
    },
  }
}

/**
 * Stream transcription using Web Speech API with MediaStream
 * This is designed to work with the existing hearing pipeline
 *
 * Nothing in here surfaces UI: every failure is delivered as a rejected `text`
 * promise plus an error on both streams (and `onError` when the caller passes it), so
 * the caller owns the toast. The messages are kept verbatim from the settings-page
 * version that raised them, so a host can show the same copy.
 */
export function streamWebSpeechAPITranscription(
  _mediaStream: MediaStream,
  options?: WebSpeechAPIExtraOptions & {
    onSentenceEnd?: (delta: string) => void
    onSpeechEnd?: (text: string) => void
  },
): StreamTranscriptionResult & { recognition?: any } {
  const deferredText = createDeferred<string>()
  let fullText = ''
  let textStreamCtrl: ReadableStreamDefaultController<string> | undefined
  let fullStreamCtrl: ReadableStreamDefaultController<StreamTranscriptionDelta> | undefined
  let recognitionInstance: any = null

  const fullStream = new ReadableStream<StreamTranscriptionDelta>({
    start(controller) {
      fullStreamCtrl = controller
    },
  })

  const textStream = new ReadableStream<string>({
    start(controller) {
      textStreamCtrl = controller
    },
    cancel: () => {
      // Clean up recognition when stream is cancelled
      if (recognitionInstance) {
        try {
          recognitionInstance.stop()
        }
        catch {}
      }
    },
  })

  if (!hasSpeechRecognition()) {
    const error = new Error('Web Speech API is not available in this environment.')
    deferredText.reject(error)
    deferredText.isRejected = true
    textStreamCtrl?.error(error)
    fullStreamCtrl?.error(error)
    return {
      fullStream,
      text: deferredText.promise,
      textStream,
    }
  }

  const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  const recognition = new SpeechRecognition()
  recognitionInstance = recognition

  const isMobileWebKit = typeof navigator !== 'undefined'
    && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

  recognition.lang = options?.language || 'en-US'
  // NOTICE: iOS WebKit / WKWebView does not support continuous mode and drops connections with network errors if continuous is true
  recognition.continuous = isMobileWebKit ? false : (options?.continuous ?? true)
  recognition.interimResults = options?.interimResults ?? true // Default to true for real-time feedback
  recognition.maxAlternatives = options?.maxAlternatives ?? 1

  recognition.onresult = (event: any) => {
    let finalTranscript = ''
    let interimTranscript = ''

    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i]
      const transcript = result[0]?.transcript || ''

      if (result.isFinal) {
        finalTranscript += `${transcript} `
      }
      else if (recognition.interimResults) {
        interimTranscript += `${transcript} `
      }
    }

    // Emit final results when we have them
    if (finalTranscript.trim()) {
      const trimmedTranscript = finalTranscript.trim()
      fullText = `${fullText}${trimmedTranscript} `
      const delta: StreamTranscriptionDelta = {
        type: 'transcript.text.delta',
        delta: trimmedTranscript,
      }
      fullStreamCtrl?.enqueue(delta)
      textStreamCtrl?.enqueue(trimmedTranscript)
      options?.onSentenceEnd?.(trimmedTranscript)
    }
    else if (interimTranscript.trim()) {
      // On iOS WKWebView and mobile WebKit, results stream almost exclusively as interim until pause
      const trimmedInterim = interimTranscript.trim()
      const delta: StreamTranscriptionDelta = {
        type: 'transcript.text.delta',
        delta: trimmedInterim,
      }
      fullStreamCtrl?.enqueue(delta)
      textStreamCtrl?.enqueue(trimmedInterim)
      options?.onSentenceEnd?.(trimmedInterim)
    }
  }

  recognition.onerror = (event: any) => {
    const errorType = event.error || 'unknown'

    if (errorType === 'no-speech') {
      return
    }

    if (errorType === 'aborted') {
      return
    }

    const isNetworkError = errorType === 'network'
    let errorMsg = `Speech recognition error: ${errorType}`
    if (isNetworkError) {
      errorMsg = 'Web Speech API network error: Unable to reach speech service. If using Brave or privacy shields, speech recognition servers are blocked by default. Please switch to Local Whisper or test in Chrome/Safari.'
    }
    else if (errorType === 'not-allowed') {
      errorMsg = 'Microphone permission was denied. Please grant microphone access in browser settings.'
    }
    else if (errorType === 'service-not-allowed') {
      errorMsg = 'Speech recognition service is not allowed by this browser or platform.'
    }

    const error = new Error(errorMsg)
    options?.onError?.(errorMsg)
    fullStreamCtrl?.error(error)
    textStreamCtrl?.error(error)
    deferredText.reject(error)
    deferredText.isRejected = true
    options?.onSpeechEnd?.(fullText)
  }

  recognition.onend = () => {
    // If continuous mode, not aborted, and not rejected due to an error, restart recognition
    if (options?.continuous !== false && !options?.abortSignal?.aborted && !deferredText.isRejected) {
      // Use the current recognitionInstance to ensure we're using the correct instance
      const currentRecognition = recognitionInstance || recognition

      // Small delay before restarting to avoid rapid restart loops
      setTimeout(() => {
        if (options?.abortSignal?.aborted || deferredText.isRejected)
          return
        try {
          currentRecognition.start()
        }
        catch {
          // If restart fails, create a new instance
          try {
            createAndStartNewRecognitionInstance(recognition)
          }
          catch (newErr) {
            const error = new Error(`Failed to restart recognition: ${newErr instanceof Error ? newErr.message : String(newErr)}`)
            fullStreamCtrl?.error(error)
            textStreamCtrl?.error(error)
            deferredText.reject(error)
            deferredText.isRejected = true
          }
        }
      }, 100)
    }
    else {
      // Don't try to enqueue/close if the stream has already been aborted/errored
      if (options?.abortSignal?.aborted || deferredText.isRejected) {
        return
      }

      const doneDelta: StreamTranscriptionDelta = {
        type: 'transcript.text.done',
        delta: '',
      }
      fullStreamCtrl?.enqueue(doneDelta)
      fullStreamCtrl?.close()
      textStreamCtrl?.close()
      if (!deferredText.isResolved && !deferredText.isRejected) {
        deferredText.resolve(fullText)
        deferredText.isResolved = true
      }
      options?.onSpeechEnd?.(fullText)
    }
  }

  // Handle abort signal
  if (options?.abortSignal) {
    options.abortSignal.addEventListener('abort', () => {
      try {
        recognition.stop()
      }
      catch {}
      const error = new DOMException('Aborted', 'AbortError')
      fullStreamCtrl?.error(error)
      textStreamCtrl?.error(error)
      deferredText.reject(error)
      deferredText.isRejected = true
    })
  }

  function createAndStartNewRecognitionInstance(sourceRecognition: any): any {
    const newRecognition = new SpeechRecognition()
    newRecognition.lang = sourceRecognition.lang
    newRecognition.continuous = sourceRecognition.continuous
    newRecognition.interimResults = sourceRecognition.interimResults
    newRecognition.maxAlternatives = sourceRecognition.maxAlternatives
    newRecognition.onresult = sourceRecognition.onresult
    newRecognition.onerror = sourceRecognition.onerror
    newRecognition.onend = sourceRecognition.onend
    recognitionInstance = newRecognition
    newRecognition.start()
    return newRecognition
  }

  function startRecognition() {
    try {
      recognition.start()
      return true
    }
    catch (error: any) {
      // Common errors:
      // - "already started": Recognition is already running
      // - "not-allowed": Microphone permission denied
      // - "service-not-allowed": Service not available
      const errorMessage = error?.message || String(error)

      if (errorMessage.includes('already') || errorMessage.includes('started')) {
        // Recognition is already running, this is OK
        return true
      }

      if (errorMessage.includes('not-allowed') || errorMessage.includes('permission')) {
        // Permission denied - user needs to grant microphone access
        const err = new Error('Microphone permission denied. Please grant microphone access and try again.')
        fullStreamCtrl?.error(err)
        textStreamCtrl?.error(err)
        deferredText.reject(err)
        deferredText.isRejected = true
        return false
      }

      // For other errors, try creating a new instance
      try {
        createAndStartNewRecognitionInstance(recognition)
        return true
      }
      catch (restartError: any) {
        const err = new Error(`Failed to start Web Speech API recognition: ${restartError?.message || String(restartError)}`)
        fullStreamCtrl?.error(err)
        textStreamCtrl?.error(err)
        deferredText.reject(err)
        deferredText.isRejected = true
        return false
      }
    }
  }

  // If the immediate start fails it is usually a permission prompt the browser raises
  // asynchronously: the instance is already built, so it can still be started later.
  startRecognition()

  return {
    fullStream,
    text: deferredText.promise,
    textStream,
    recognition: recognitionInstance,
  }
}

/**
 * Web Speech API (browser dictation).
 *
 * The recognition engine is the operating system's, reached through a browser global,
 * so there is nothing to configure and nothing to download — but also nothing to talk
 * to outside a browser: `isAvailableBy` refuses Node and Electron even though Electron
 * is Chromium, because the API depends on vendor-embedded keys those builds lack.
 *
 * It is the one local transcription entry that streams: results arrive as interim and
 * final deltas from a live microphone, so it declares streaming input and output and
 * no buffered `generateOutput`.
 */
export const providerBrowserWebSpeechAPI = defineProvider<BrowserWebSpeechAPIConfig>({
  id: 'browser-web-speech-api',
  name: 'Web Speech API (Browser)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.browser-web-speech-api.title'),
  description: 'Browser-native dictation (OS-dependent)',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.browser-web-speech-api.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt', 'streaming-transcription'],
  icon: 'i-solar:microphone-bold-duotone',
  requiresCredentials: false,

  isAvailableBy: async () => {
    // Web Speech API is only available in browser contexts, NOT in Electron
    // Even though Electron uses Chromium, Web Speech API requires Google's embedded API keys
    // which are not available in Electron, causing it to fail at runtime
    if (typeof window === 'undefined')
      return false

    // Explicitly exclude Electron - Web Speech API doesn't work there
    if (isStageTamagotchi())
      return false

    // Check if API is available in browser
    return hasSpeechRecognition()
  },

  // The config form: four pre-filled recognition options, none localized below
  // because the old registry entry gave these fields no i18n keys.
  createProviderConfig: () => browserWebSpeechAPIConfigSchema,

  createProvider() {
    // Web Speech API needs no config; the options are applied per recognition call.
    return createWebSpeechAPIProvider()
  },

  extraMethods: {
    async listModels(): Promise<ModelInfo[]> {
      return [
        {
          id: 'web-speech-api',
          name: 'Web Speech API',
          provider: 'browser-web-speech-api',
          description: 'Browser-native speech recognition (no API keys required)',
          contextLength: 0,
          deprecated: false,
        },
      ]
    },
  },

  validators: {
    validateConfig: [({ t }) => ({
      id: 'browser-web-speech-api:check-config',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
      validator: () => {
        // No credentials to check: the only precondition is browser support, so an
        // available runtime auto-configures.
        if (!hasSpeechRecognition()) {
          return {
            errors: [{ error: new Error('Web Speech API is not available. It requires a browser context with SpeechRecognition support (Chrome, Edge, Safari).') }],
            reason: 'Web Speech API is not available in this environment.',
            reasonKey: '',
            valid: false,
          }
        }

        return {
          errors: [],
          reason: '',
          reasonKey: '',
          valid: true,
        }
      },
    })],
  },

  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
  }),

  capabilities: {
    transcription: {
      protocol: 'websocket',
      generateOutput: false,
      streamOutput: true,
      streamInput: true,
    },
  },
})
