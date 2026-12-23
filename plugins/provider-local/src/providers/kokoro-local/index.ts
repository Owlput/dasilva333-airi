import type { KokoroConvertInput, KokoroProvider } from '@proj-airi/inference-kokoro'
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { getKokoroProvider } from '@proj-airi/inference-kokoro'
import { getDefaultKokoroModel, getKokoroVoiceList, KOKORO_MODELS, kokoroModelsToModelInfo } from '@proj-airi/inference-kokoro/models'
import { MODEL_IDS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { getCachedWebGPUCapabilities } from '@proj-airi/stage-shared/webgpu'

import { defineProvider } from '../registry'

/**
 * File suffix transformers.js appends per dtype, over the ONNX model name (`fp32` is
 * unsuffixed). Mirrors `DEFAULT_DTYPE_SUFFIX_MAPPING`, which is not a public export
 * of `@huggingface/transformers`.
 */
const KOKORO_DTYPE_FILE_SUFFIX: Record<string, string> = {
  fp16: '_fp16',
  fp32: '',
  q4: '_q4',
  q4f16: '_q4f16',
  q8: '_quantized',
}

/**
 * NOTICE: `extraMethods.listModels` gets no translation function while model
 * descriptions are i18n keys; `nameLocalize({ t })` binds the translator here, and
 * until then the keys are returned as-is.
 */
let translate: (key: string) => string = key => key

export interface KokoroLocalConfig {
  model?: string
  voiceId?: string
}

const kokoroLocalFields = {
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.kokoro-local.fields.field.model.label',
    descriptionKey: 'settings.pages.providers.provider.kokoro-local.fields.field.model.description',
    // Default quantization depends on runtime device detection, which may not have run at import.
    get default() {
      return getDefaultKokoroModel(getCachedWebGPUCapabilities())
    },
    section: 'advanced',
  },
  voiceId: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.kokoro-local.fields.field.voice-id.label',
    default: '',
  },
} satisfies ProviderFormFields<KokoroLocalConfig>

export const providerKokoroLocal = defineProvider<KokoroLocalConfig>({
  id: 'kokoro-local',
  name: 'Kokoro TTS',
  nameLocalize: ({ t }) => {
    // Settings pages pass the real `t` before reading the model list; bind it here.
    translate = t
    return t('settings.pages.providers.provider.kokoro-local.title')
  },
  description: 'Native AI - Local text-to-speech using Kokoro-82M',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.kokoro-local.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:speaker',
  requiresCredentials: false,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'kokoro',

  fields: kokoroLocalFields,

  /** A on-device engine that needs no setup, so it leads the speech picker. */
  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
  }),

  // This engine's voices are chosen as named profiles that carry their own pitch and rate.
  voiceProfiles: true,

  // Synthesis takes no pitch parameter, so the app re-times playback to raise or lower it.
  provides: [PROVIDER_SERVICES.playbackRatePitch],

  /** The one voice model the engine ships. */
  taskModels: {
    speech: [
      { id: 'onnx-community/Kokoro-82M-v1.0-ONNX', name: 'Kokoro 82M v1.0 (WebGPU)' },
    ],
  },

  /** The voices the picker offers before the engine has listed them. */
  taskVoices: {
    speech: [
      { id: 'af_heart', name: 'Heart (Female · Warm)', group: 'Kokoro Voices' },
      { id: 'af_bella', name: 'Bella (Female · Soft)', group: 'Kokoro Voices' },
      { id: 'af_nicole', name: 'Nicole (Female · Energetic)', group: 'Kokoro Voices' },
      { id: 'af_sky', name: 'Sky (Female · Sweet)', group: 'Kokoro Voices' },
      { id: 'af_sarah', name: 'Sarah (Female · Professional)', group: 'Kokoro Voices' },
      { id: 'am_adam', name: 'Adam (Male · Natural)', group: 'Kokoro Voices' },
      { id: 'am_michael', name: 'Michael (Male · Deep)', group: 'Kokoro Voices' },
    ],
  },

  /** `voice` is the default `voiceId` for a fresh profile. */
  defaults: {
    voice: 'af_heart',
  },

  // Model ids are dtypes (`q8`); the cache holds `model_quantized.onnx` under the
  // shared transformers repo path, so the key is the repo plus the dtype file suffix.
  cache: {
    store: 'transformers',
    key: (modelId) => {
      const model = KOKORO_MODELS.find(entry => entry.id === modelId)
      if (!model)
        return undefined
      const suffix = KOKORO_DTYPE_FILE_SUFFIX[model.quantization] ?? ''
      return `${MODEL_IDS.KOKORO}/resolve/main/onnx/model${suffix}.onnx`
    },
  },

  createProvider(config) {
    // Resolved lazily: importing this definition must not spawn the worker; the first
    // synthesis does.
    const enginePromise = getKokoroProvider()

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        baseURL: 'http://kokoro-local/v1/',
        model: 'kokoro-82m',
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (!init?.body || typeof init.body !== 'string') {
            throw new Error('Invalid request body')
          }

          // Parse the OpenAI-compatible request body the speech store sends.
          const body = JSON.parse(init.body) as { input?: string, voice?: string }
          const voice = body.voice

          if (!voice) {
            throw new Error('Voice parameter is required')
          }

          const engine = await enginePromise

          // Ensure the model is loaded before generating speech. The model id is the
          // engine catalog's, so the provider never learns a dtype.
          const modelId = config.model
          if (modelId)
            unwrapContractResult(await engine.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: modelId }))

          // Generate audio in the worker thread; the artifact is the decoded clip, and
          // the WAV this provider answers with is its container.
          const buffer = encodeWav(await settle(engine.invoke(
            { text: body.input ?? '', voice: voice as KokoroConvertInput['voice'] },
            { profileId: DEFAULT_PROVIDER_PROFILE_ID },
          )))

          return new Response(buffer, {
            status: 200,
            headers: {
              'Content-Type': 'audio/wav',
            },
          })
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => {
      return kokoroModelsToModelInfo(getCachedWebGPUCapabilities(), key => translate(key))
    },
    listVoices: async (): Promise<VoiceInfo[]> => {
      return getKokoroVoiceList()
    },

    // Loading a quantization is the settings page's download hook; engine progress
    // (percent/file/bytes) drives its progress bar.
    async loadModel(config, _provider, hooks) {
      const modelId = config.model

      if (!modelId) {
        throw new Error('No model specified')
      }

      const modelDef = KOKORO_MODELS.find(m => m.id === modelId)
      if (!modelDef) {
        throw new Error(`Invalid model: ${modelId}. Must be one of: ${KOKORO_MODELS.map(m => m.id).join(', ')}`)
      }

      // Validate platform requirements
      if (modelDef.platform === 'webgpu') {
        // NOTICE: structural read rather than `navigator.gpu`: this package carries the
        // DOM lib but not `@webgpu/types`, and the check only needs presence.
        const hasWebGPU = Boolean((globalThis as { navigator?: { gpu?: unknown } }).navigator?.gpu)
        if (!hasWebGPU) {
          throw new Error('WebGPU is required for this model but is not available in your browser')
        }
      }

      const engine: KokoroProvider = await getKokoroProvider()
      const onProgress = hooks?.onProgress
        ? (progress: ProgressPayload) => {
            hooks.onProgress!({
              status: 'progress',
              file: progress.file || '',
              name: progress.file || '',
              progress: progress.percent,
              loaded: progress.loaded ?? 0,
              total: progress.total ?? 0,
            })
          }
        : undefined

      unwrapContractResult(await engine.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: modelDef.id, onProgress }))
    },
  },

  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'kokoro-local:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const model = config.model

          if (!model) {
            return {
              errors: [
                {
                  error: new Error('No model selected'),
                },
              ],
              reason: 'Please select a model from the dropdown menu',
              reasonKey: '',
              valid: false,
            }
          }

          if (!KOKORO_MODELS.some(m => m.id === model)) {
            return {
              errors: [
                {
                  error: new Error(`Invalid model: ${model}`),
                },
              ],
              reason: `Invalid model. Must be one of: ${KOKORO_MODELS.map(m => m.id).join(', ')}`,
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

  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
