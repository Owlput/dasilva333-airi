import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { System1Response } from '../../types'

import { getLayaProvider } from '@proj-airi/inference-onnxruntime/laya/client'
import { downloadLayaModel } from '@proj-airi/inference-onnxruntime/laya/store'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'

import { defineProvider } from '../registry'

const defaultModel = 'tozp/laya-onnx'

export interface LayaLocalConfig {
  model?: string
  enableWebGpu?: boolean
}

const layaLocalFields = {
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.laya-local.fields.field.model.label',
    descriptionKey: 'settings.pages.providers.provider.laya-local.fields.field.model.description',
    placeholderKey: 'settings.pages.providers.provider.laya-local.fields.field.model.placeholder',
    default: defaultModel,
  },
  enableWebGpu: {
    control: 'checkbox',
    labelKey: 'settings.pages.providers.provider.laya-local.fields.field.enable-web-gpu.label',
    descriptionKey: 'settings.pages.providers.provider.laya-local.fields.field.enable-web-gpu.description',
    default: false,
  },
} satisfies ProviderFormFields<LayaLocalConfig>

export const providerLayaLocal = defineProvider<LayaLocalConfig>({
  id: 'laya-local',
  order: 2,
  name: 'Local Laya (On-Device)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.laya-local.title'),
  description: 'Client-side ModernBERT System 1 classification running locally via WebGPU/WASM',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.laya-local.description'),
  tasks: ['system1'],
  icon: 'i-solar:laptop-minimalistic-bold-duotone',

  fields: layaLocalFields,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'laya',

  // The two precision builds share one Cache Storage scope, which the store can fetch.
  cache: { store: 'laya' },

  taskModels: {
    system1: [
      { id: 'tozp/laya-onnx', name: 'Laya INT8 (424 MB, CPU Recommended)', description: 'On-device ModernBERT quantized INT8 sequence classifier' },
      { id: 'tozp/laya-onnx-fp16', name: 'Laya FP16 (843 MB, CPU)', description: 'On-device ModernBERT FP16 precision sequence classifier' },
    ],
  },

  createProvider(config) {
    return {
      systemOne: async (state: string | object, questions: Record<string, unknown>, model?: string): Promise<System1Response> => {
        const engine = await getLayaProvider()
        // The checkpoint is an activation choice, not an invoke option: ask for it,
        // and the engine reloads only when it differs from what is resident (it
        // treats the same precision as a no-op). The decision itself names nothing.
        unwrapContractResult(await engine.activate({
          profileId: DEFAULT_PROVIDER_PROFILE_ID,
          model: model || config?.model || 'tozp/laya-onnx',
          useWebGpu: Boolean(config?.enableWebGpu),
        }))
        const res = await settle(engine.invoke({ state: state as string | Record<string, unknown>, questions }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
        return {
          answers: res.answers,
          usage: res.usage,
        }
      },
    }
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async loadModel(config, _provider, hooks) {
      // The model id is the checkpoint: the store maps it to its files and host.
      await downloadLayaModel(config?.model ?? 'tozp/laya-onnx', {
        onProgress: (p) => {
          hooks?.onProgress?.({
            status: 'progress',
            name: p.file,
            file: p.file,
            loaded: p.loaded,
            total: p.total,
            progress: p.percentage,
          })
        },
      })
    },

    async listModels() {
      return [
        {
          id: 'tozp/laya-onnx',
          name: 'Laya INT8 (424 MB, CPU Recommended)',
          provider: 'laya-local',
          description: 'On-device ModernBERT quantized INT8 sequence classifier',
        },
        {
          id: 'tozp/laya-onnx-fp16',
          name: 'Laya FP16 (843 MB, CPU)',
          provider: 'laya-local',
          description: 'On-device ModernBERT FP16 precision sequence classifier',
        },
      ]
    },
  },

  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
  }),
})
