import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { LocalVisionProvider } from '@proj-airi/inference-transformers/blip/client'
import type { ProgressInfo } from '@xsai-transformers/shared/types'

import type { ModelInfo, ProviderInstance } from '../../types'

import { DEFAULT_LOCAL_VISION_MODEL, LOCAL_VISION_MODELS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { createLocalVisionProvider } from '@proj-airi/inference-transformers/blip/client'
import { isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'

import { defineProvider } from '../registry'

export interface BlipConfig {
  model?: string
}

const blipFields = {
  // A Hugging Face WD-tagger repo. The engine's catalog is open, so any id loads.
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.blip-local.fields.field.model.label',
    default: DEFAULT_LOCAL_VISION_MODEL,
  },
} satisfies ProviderFormFields<BlipConfig>

/** What the settings pages pass to the instance's own `loadModel`. */
interface BlipLoadOptions {
  onProgress?: (progress: ProgressPayload) => void
  signal?: AbortSignal
}

export interface BlipLocalProvider {
  captionImage: (url: string, opts?: { generalThreshold?: number, characterThreshold?: number, signal?: AbortSignal }) => Promise<string>
  loadModel: (opts?: BlipLoadOptions) => Promise<void>
  readonly state: string
  readonly deviceLossCount: number
  terminate: () => void
}

// The plugin ships a factory; this module owns one instance, so a definition means
// one worker.
let visionProvider: LocalVisionProvider | null = null

export function getVisionProvider(): LocalVisionProvider {
  return (visionProvider ??= createLocalVisionProvider())
}

/** The SDK's normalized progress, in the shape the provider settings hooks speak. */
function toProgressInfo(progress: ProgressPayload): ProgressInfo {
  return {
    status: 'progress',
    name: progress.file ?? '',
    file: progress.file ?? '',
    loaded: progress.loaded ?? 0,
    total: progress.total ?? 0,
    progress: progress.percent,
  }
}

/**
 * Local WD-tagger (BLIP-family) vision provider.
 * - Use: on-device Danbooru tags or a caption (card importer, vision playground, agent).
 * - Needs: a WebGPU-capable renderer.
 * - `captionImage`: one image through the resident tagger; `loadModel` (re)downloads weights.
 */
export function createBlipLocalProvider(config: BlipConfig = {}): BlipLocalProvider {
  const engine = getVisionProvider()

  return {
    captionImage: (url: string, opts?: { generalThreshold?: number, characterThreshold?: number, signal?: AbortSignal }) => settle(engine.invoke(
      {
        imageUrl: url,
        generalThreshold: opts?.generalThreshold,
        characterThreshold: opts?.characterThreshold,
      },
      { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: opts?.signal },
    )),
    loadModel: async (opts?: BlipLoadOptions) => {
      await unwrapContractResult(await engine.activate({
        profileId: DEFAULT_PROVIDER_PROFILE_ID,
        model: config.model,
        onProgress: opts?.onProgress,
        signal: opts?.signal,
      }))
    },
    get state() {
      return engine.state
    },
    get deviceLossCount() {
      return engine.deviceLossCount
    },
    terminate: () => engine.terminate(),
  }
}

export const providerBlipLocal = defineProvider<BlipConfig>({
  id: 'blip-local',
  name: 'Waifu Diffusion Tagger (WD)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.blip-local.title'),
  description: 'Useful image tagging tool that uses Danbooru tags to classify or describe images, especially effective for anime and stylized artwork.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.blip-local.description'),
  tasks: ['vision', 'image-to-text'],
  icon: 'i-solar:eye-scan-bold-duotone',
  requiresCredentials: false,
  isAvailableBy: () => isWebGPUSupported(),

  fields: blipFields,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'blip',

  /** The two tagger checkpoints the engine ships. */
  taskModels: {
    vision: [
      { id: 'SmilingWolf/wd-swinv2-tagger-v3', name: 'WD SwinV2 Tagger v3 (~450MB)' },
      { id: 'SmilingWolf/wd-v1-4-swinv2-tagger-v2', name: 'WD14 SwinV2 Tagger (~300MB)' },
    ],
  },

  /** The weights land in the shared transformers.js scope, keyed by repo id. */
  cache: { store: 'transformers' },

  createProvider(config) {
    const instance: object = createBlipLocalProvider(config)
    return instance as ProviderInstance
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async loadModel(_config, provider, hooks) {
      const providerObject: object = provider
      const instance = providerObject as BlipLocalProvider
      await instance.loadModel({
        onProgress: progress => hooks?.onProgress?.(toProgressInfo(progress)),
      })
    },

    async listModels(): Promise<ModelInfo[]> {
      return LOCAL_VISION_MODELS.map(m => ({
        id: m.id,
        name: m.name,
        provider: 'blip-local',
        description: m.description,
        contextLength: 0,
        capabilities: ['vision'],
        deprecated: false,
      }))
    },
  },

  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'blip-local:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config: BlipConfig) => {
          const url = config.model || DEFAULT_LOCAL_VISION_MODEL
          if (!url) {
            return {
              errors: [
                {
                  error: new Error('No model configured'),
                },
              ],
              reason: 'A model is required.',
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
})
