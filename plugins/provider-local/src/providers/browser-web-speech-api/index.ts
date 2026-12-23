import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { TranscriptionProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { StreamTranscriptionDelta, StreamTranscriptionResult } from '@xsai/stream-transcription'

import type { ModelInfo } from '../../types'

import { errorMessageFrom } from '@moeru/std'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { isStageTamagotchi } from '@proj-airi/stage-shared'

import { defineProvider } from '../registry'

interface BrowserSpeechRecognitionEvent {
  resultIndex: number
  results: SpeechRecognitionResultList
}

interface BrowserSpeechRecognitionErrorEvent {
  error: string
}

interface BrowserSpeechRecognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition

type WindowWithSpeechRecognition = Window & {
  SpeechRecognition?: BrowserSpeechRecognitionConstructor
  webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor
}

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

export interface BrowserWebSpeechAPIConfig {
  language?: string
  continuous?: boolean
  interimResults?: boolean
  maxAlternatives?: number
}

const browserWebSpeechAPIFields = {
  language: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.browser-web-speech-api.fields.field.language.label',
    default: 'en-US',
  },
  continuous: {
    control: 'checkbox',
    labelKey: 'settings.pages.providers.provider.browser-web-speech-api.fields.field.continuous.label',
    default: true,
  },
  interimResults: {
    control: 'checkbox',
    labelKey: 'settings.pages.providers.provider.browser-web-speech-api.fields.field.interim-results.label',
    default: true,
  },
  maxAlternatives: {
    control: 'number',
    labelKey: 'settings.pages.providers.provider.browser-web-speech-api.fields.field.max-alternatives.label',
    default: 1,
  },
} satisfies ProviderFormFields<BrowserWebSpeechAPIConfig>

/**
 * Whether this realm exposes the Web Speech API's speech recognition entry point.
 * A browser global: absence means there is no implementation, not "not configured".
 */
function hasSpeechRecognition(): boolean {
  return getSpeechRecognitionConstructor() !== null
}

function getSpeechRecognitionConstructor(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === 'undefined')
    return null
  const speechWindow = window as WindowWithSpeechRecognition
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null
}

/**
 * Web Speech API speech recognition provider.
 * - Browser-only (Chrome, Edge, Safari, Chromium); unavailable in Node and Electron.
 * - Needs microphone permission; language support depends on the browser.
 */
export function createWebSpeechAPIProvider(): TranscriptionProviderWithExtraOptions<string, WebSpeechAPIExtraOptions> {
  // Check if Web Speech API is available
  if (!hasSpeechRecognition()) {
    throw new Error('Web Speech API is not available in this environment. It requires a browser context with SpeechRecognition support (Chrome, Edge, Safari).')
  }

  const SpeechRecognition = getSpeechRecognitionConstructor()
  if (!SpeechRecognition) {
    throw new Error('Web Speech API is not available in this environment. It requires a browser context with SpeechRecognition support (Chrome, Edge, Safari).')
  }

  return {
    transcription: (model: string, extraOptions?: WebSpeechAPIExtraOptions) => {
      return {
        baseURL: 'about:blank', // Web Speech API doesn't use HTTP endpoints
        model: model || 'web-speech-api',
        fetch: async (_request: RequestInfo | URL, _init?: RequestInit) => {
          // Live streaming only: no file-based transcription, so reject any request body.
          if (_init?.body) {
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

          recognition.onresult = (event) => {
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

          recognition.onerror = (event) => {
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

          const response: object = textStream
          return response as Response
        },
      }
    },
  }
}

/**
 * Stream transcription over a live `MediaStream`, for the hearing pipeline.
 * Surfaces no UI: a failure rejects `text` and errors both streams (and `onError`);
 * the caller owns the toast.
 */
export function streamWebSpeechAPITranscription(
  _mediaStream: MediaStream,
  options?: WebSpeechAPIExtraOptions & {
    onSentenceEnd?: (delta: string) => void
    onSpeechEnd?: (text: string) => void
  },
): StreamTranscriptionResult & { recognition?: unknown } {
  const deferredText = createDeferred<string>()
  let fullText = ''
  let textStreamCtrl: ReadableStreamDefaultController<string> | undefined
  let fullStreamCtrl: ReadableStreamDefaultController<StreamTranscriptionDelta> | undefined
  let recognitionInstance: BrowserSpeechRecognition | null = null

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

  const SpeechRecognition = getSpeechRecognitionConstructor()
  if (!SpeechRecognition) {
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

  const recognition = new SpeechRecognition()
  recognitionInstance = recognition

  const isMobileWebKit = typeof navigator !== 'undefined'
    && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

  recognition.lang = options?.language || 'en-US'
  // NOTICE: iOS WebKit / WKWebView does not support continuous mode and drops connections with network errors if continuous is true
  recognition.continuous = isMobileWebKit
    ? false
    : (options?.continuous ?? true)
  recognition.interimResults = options?.interimResults ?? true // Default to true for real-time feedback
  recognition.maxAlternatives = options?.maxAlternatives ?? 1

  recognition.onresult = (event) => {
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

  recognition.onerror = (event) => {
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
            const error = new Error(`Failed to restart recognition: ${errorMessageFrom(newErr) ?? (String(newErr))}`)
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

  function createAndStartNewRecognitionInstance(sourceRecognition: BrowserSpeechRecognition): BrowserSpeechRecognition {
    if (!SpeechRecognition)
      throw new Error('Web Speech API is not available in this environment.')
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
    catch (error: unknown) {
      // Common errors:
      // - "already started": Recognition is already running
      // - "not-allowed": Microphone permission denied
      // - "service-not-allowed": Service not available
      const errorMessage = errorMessageFrom(error) ?? String(error)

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
      catch (restartError: unknown) {
        const err = new Error(`Failed to start Web Speech API recognition: ${errorMessageFrom(restartError) ?? String(restartError)}`)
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
 * Web Speech API (browser dictation): the OS recognition engine via a browser global.
 * Nothing to configure or download; `isAvailableBy` refuses Node and Electron, which
 * lack the vendor-embedded keys. Streams deltas; no buffered `generateOutput`.
 */
export const providerBrowserWebSpeechAPI = defineProvider<BrowserWebSpeechAPIConfig>({
  id: 'browser-web-speech-api',
  // The browser itself implements this one: no weights, no endpoint, no setup.
  provides: [PROVIDER_SERVICES.browserSpeech],
  name: 'Web Speech API (Browser)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.browser-web-speech-api.title'),
  description: 'Browser-native dictation (OS-dependent)',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.browser-web-speech-api.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
    'streaming-transcription',
  ],
  icon: 'i-solar:microphone-bold-duotone',
  requiresCredentials: false,
  // The recogniser is the browser's; there is no model to choose.
  requiresModel: false,

  isAvailableBy: async () => {
    // Browser contexts only: Electron's Chromium lacks the vendor-embedded API keys.
    if (typeof window === 'undefined')
      return false

    if (isStageTamagotchi())
      return false

    // Check if API is available in browser
    return hasSpeechRecognition()
  },

  // The config form: four pre-filled recognition options.
  fields: browserWebSpeechAPIFields,

  /** The browser picks the voice and the recogniser, so there is one nameless entry. */
  taskModels: {
    speech: [
      { id: '', name: 'System Default Voice' },
    ],
    hearing: [
      { id: '', name: 'System Default Speech Recognition' },
    ],
  },

  taskVoices: {
    speech: [
      { id: '', name: 'System Default Browser Voice', group: 'Web Speech API' },
    ],
  },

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
    validateConfig: [
      ({ t }) => ({
        id: 'browser-web-speech-api:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: () => {
        // No credentials: browser support is the only precondition, so an available
        // runtime auto-configures.
          if (!hasSpeechRecognition()) {
            return {
              errors: [
                {
                  error: new Error('Web Speech API is not available. It requires a browser context with SpeechRecognition support (Chrome, Edge, Safari).'),
                },
              ],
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
      }),
    ],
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
