import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { LocalVisionProvider } from '@proj-airi/inference-transformers/blip/client'
import type { ProgressInfo } from '@xsai-transformers/shared/types'

import type { ModelInfo, ProviderInstance } from '../../types'

import { DEFAULT_LOCAL_VISION_MODEL, LOCAL_VISION_MODELS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { createLocalVisionProvider } from '@proj-airi/inference-transformers/blip/client'
import { isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'
import { z } from 'zod'

import { defineProvider } from '../registry'

const blipConfigSchema = z.object({
  // A Hugging Face WD-tagger repo. The engine's catalog is open, so any id loads.
  model: z
    .string()
    .default(DEFAULT_LOCAL_VISION_MODEL),
})

type BlipConfig = z.input<typeof blipConfigSchema>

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

/**
 * The plugin ships a factory, not a singleton: an engine instance is the caller's
 * to own. This module owns exactly one, so a definition means one worker.
 */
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
 *
 * Use when:
 * - An image has to become Danbooru-style tags or a caption on-device, for the
 *   character-card importer, the vision playground or the autonomous agent.
 *
 * Expects:
 * - A WebGPU-capable renderer.
 *
 * Returns:
 * - The provider the app treats as `blip-local`: `captionImage` runs one image
 *   through the resident tagger, `loadModel` downloads/replaces its weights.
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

  createProviderConfig: () => blipConfigSchema,

  createProvider(config) {
    return createBlipLocalProvider(config) as unknown as ProviderInstance
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async loadModel(_config, provider, hooks) {
      const instance = provider as unknown as BlipLocalProvider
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
              errors: [{ error: new Error('No model configured') }],
              reason: 'A model is required.',
              reasonKey: '',
              valid: false,
            }
          }
          return { errors: [], reason: '', reasonKey: '', valid: true }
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
