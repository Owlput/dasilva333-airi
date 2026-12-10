import type { KokoroConvertInput, KokoroProvider } from '@proj-airi/inference-kokoro'
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { getKokoroProvider } from '@proj-airi/inference-kokoro'
import { getDefaultKokoroModel, getKokoroVoiceList, KOKORO_MODELS, kokoroModelsToModelInfo } from '@proj-airi/inference-kokoro/models'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { getCachedWebGPUCapabilities } from '@proj-airi/stage-shared/webgpu'
import { z } from 'zod'

import { defineProvider } from '../registry'

/**
 * The `t` the catalogue builds this definition's config schema with.
 *
 * NOTICE: `extraMethods.listModels` is called without a translation function, while
 * every Kokoro model description is an i18n key (`KOKORO_MODELS[].descriptionKey`).
 * The catalogue calls `createProviderConfig({ t })` once, before it ever lists models,
 * so the schema build is where the definition can bind the translator. Before that
 * call it answers the keys themselves — the same thing the engine does with no `t`.
 */
let translate: (key: string) => string = key => key

const kokoroLocalConfigSchema = z.object({
  model: z
    .string('Model')
    .optional(),
  voiceId: z
    .string('Voice')
    .optional()
    .default(''),
})

type KokoroLocalConfig = z.input<typeof kokoroLocalConfigSchema>

export const providerKokoroLocal = defineProvider<KokoroLocalConfig>({
  id: 'kokoro-local',
  name: 'Kokoro TTS',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.kokoro-local.title'),
  description: 'Native AI - Local text-to-speech using Kokoro-82M',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.kokoro-local.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:speaker',
  requiresCredentials: false,

  // The default quantization depends on the device detected at runtime, so it is
  // resolved when the catalogue builds the schema rather than at module import: a
  // `shader-f16`-capable GPU gets `fp16-webgpu`, otherwise the WebGPU fp32 path, and a
  // WebGPU-less host the WASM fallback.
  createProviderConfig: ({ t }) => {
    translate = t

    return kokoroLocalConfigSchema.extend({
      model: kokoroLocalConfigSchema.shape.model
        .default(getDefaultKokoroModel(getCachedWebGPUCapabilities()))
        .meta({
          labelLocalized: t('settings.pages.providers.provider.kokoro-local.fields.field.model.label'),
          descriptionLocalized: t('settings.pages.providers.provider.kokoro-local.fields.field.model.description'),
        }),
    })
  },

  createProvider(config) {
    // The engine client is resolved lazily: importing this definition must not spawn
    // the worker, only the first synthesis does.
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

    // Loading a quantization is the download hook the settings page drives: the engine
    // reports percent/file/bytes, which the page renders as a progress bar.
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
    validateConfig: [({ t }) => ({
      id: 'kokoro-local:check-config',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
      validator: (config) => {
        const model = config.model

        if (!model) {
          return {
            errors: [{ error: new Error('No model selected') }],
            reason: 'Please select a model from the dropdown menu',
            reasonKey: '',
            valid: false,
          }
        }

        if (!KOKORO_MODELS.some(m => m.id === model)) {
          return {
            errors: [{ error: new Error(`Invalid model: ${model}`) }],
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
    })],
  },

  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
