import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { ChatProvider } from '@xsai-ext/providers/utils'
import type { ProgressInfo } from '@xsai-transformers/shared/types'

import type { ModelInfo } from '../../types'

import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { getMoondreamProvider } from '@proj-airi/inference-transformers/moondream/client'
import { isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'

import { defineProvider } from '../registry'
import { openAIChatChunk, openAIChatCompletion, SSE_DONE } from '../web-rwkv/format'

export interface MoondreamConfig {
  model?: string
}

const moondreamFields = {
  // The engine runs one repo; the catalog is closed at it.
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.moondream-local.fields.field.model.label',
    default: 'Xenova/moondream2',
  },
} satisfies ProviderFormFields<MoondreamConfig>

interface OpenAIChatBody {
  messages?: Array<{ role: string, content: unknown }>
  model?: string
  stream?: boolean
  temperature?: number
  top_p?: number
  max_tokens?: number
}

/** What the settings pages pass to the instance's own `loadModel`. */
interface MoondreamLoadOptions {
  onProgress?: (progress: ProgressPayload) => void
  signal?: AbortSignal
}

export interface MoondreamChatProvider extends ChatProvider {
  captionImage: (url: string, opts?: { prompt?: string, signal?: AbortSignal }) => Promise<string>
  loadModel: (onProgressOrOptions?: ((progress: ProgressPayload) => void) | MoondreamLoadOptions, options?: { signal?: AbortSignal }) => Promise<void>
  readonly state: string
  readonly isModelLoaded: boolean
  readonly deviceLossCount: number
  terminate: () => void
}

function extractImageAndPrompt(messages: Array<{ role: string, content: unknown }>): { imageUrl: string | null, prompt: string } {
  let imageUrl: string | null = null
  const promptParts: string[] = []

  for (const m of messages) {
    if (typeof m.content === 'string') {
      promptParts.push(m.content)
    }
    else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === 'image_url' && part.image_url?.url) {
          imageUrl = part.image_url.url
        }
        else if (part?.type === 'text' && typeof part.text === 'string') {
          promptParts.push(part.text)
        }
      }
    }
  }

  const prompt = promptParts.filter(Boolean).join('\n\n').trim()
  return { imageUrl, prompt }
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
 * Local Moondream2 vision-language chat provider. Its in-browser `fetch` mock
 * intercepts `/chat/completions`, so the chat store and `useLLM` dispatch multimodal
 * requests to on-device Moondream2.
 */
export function createMoondreamChatProvider(config: MoondreamConfig = {}): MoondreamChatProvider {
  const defaultModelId = config.model || 'Xenova/moondream2'
  const engine = getMoondreamProvider()

  /** Drain one answer out of the engine's stream, throwing the failure. */
  async function answer(imageUrl: string, prompt?: string, signal?: AbortSignal): Promise<string> {
    return settle(engine.invoke({ imageUrl, prompt }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal }))
  }

  const chatProvider: ChatProvider = {
    chat: (model: string) => ({
      baseURL: 'http://moondream-local/v1/',
      model: model || defaultModelId,
      headers: {},
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = (init?.body && typeof init.body === 'string'
          ? JSON.parse(init.body)
          : {}) as OpenAIChatBody
        const modelId = body.model?.trim() || defaultModelId

        if (engine.state !== 'ready') {
          unwrapContractResult(await engine.activate({
            profileId: DEFAULT_PROVIDER_PROFILE_ID,
            model: defaultModelId,
            signal: init?.signal ?? undefined,
          }))
        }

        const { imageUrl, prompt } = extractImageAndPrompt(body.messages ?? [])

        if (!imageUrl) {
          throw new Error('[Moondream2] No image was provided in the chat request. Moondream2 requires an image input.')
        }

        const id = `chatcmpl-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const encoder = new TextEncoder()

        if (body.stream) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { role: 'assistant' }, null)))
                const text = await answer(imageUrl, prompt, init?.signal ?? undefined)
                if (text) {
                  controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { content: text }, null)))
                }
                controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, {}, 'stop')))
                controller.enqueue(encoder.encode(SSE_DONE))
                controller.close()
              }
              catch (error) {
                controller.error(error)
              }
            },
          })

          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          })
        }

        const text = await answer(imageUrl, prompt, init?.signal ?? undefined)
        return new Response(openAIChatCompletion(id, created, modelId, text, 0, 0), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    }),
  }

  return Object.assign(chatProvider, {
    captionImage: (url: string, opts?: { prompt?: string, signal?: AbortSignal }) => answer(url, opts?.prompt, opts?.signal),
    loadModel: async (onProgressOrOptions?: ((progress: ProgressPayload) => void) | MoondreamLoadOptions, options?: { signal?: AbortSignal }) => {
      let onProgress: ((progress: ProgressPayload) => void) | undefined
      let loadOptions: { signal?: AbortSignal } | undefined

      if (typeof onProgressOrOptions === 'function') {
        onProgress = onProgressOrOptions
        loadOptions = options
      }
      else if (onProgressOrOptions && typeof onProgressOrOptions === 'object') {
        if (typeof onProgressOrOptions.onProgress === 'function') {
          onProgress = onProgressOrOptions.onProgress
        }
        loadOptions = onProgressOrOptions
      }

      unwrapContractResult(await engine.activate({
        profileId: DEFAULT_PROVIDER_PROFILE_ID,
        model: defaultModelId,
        onProgress,
        signal: loadOptions?.signal,
      }))
    },
    get state() {
      return engine.state
    },
    get isModelLoaded() {
      return engine.state === 'ready'
    },
    get deviceLossCount() {
      return engine.deviceLossCount
    },
    terminate: () => engine.terminate(),
  })
}

export const providerMoondreamLocal = defineProvider<MoondreamConfig>({
  id: 'moondream-local',
  name: 'Moondream2 VLM (Local, WebGPU)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.moondream-local.title'),
  description: 'On-device 1.6B Vision-Language Model running in browser via WebGPU for natural image understanding and visual Q&A.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.moondream-local.description'),
  tasks: ['vision', 'image-to-text'],
  icon: 'i-solar:eye-scan-bold-duotone',
  requiresCredentials: false,
  isAvailableBy: () => isWebGPUSupported(),

  fields: moondreamFields,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'moondream',

  /** The one vision-language checkpoint the engine ships. */
  taskModels: {
    vision: [
      { id: 'Xenova/moondream2', name: 'Moondream2 (1.6B ~700MB)' },
    ],
  },

  /** The weights land in the shared transformers.js scope, keyed by repo id. */
  cache: { store: 'transformers' },

  createProvider(config) {
    return createMoondreamChatProvider(config)
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async loadModel(_config, provider, hooks) {
      const instance = provider as MoondreamChatProvider
      await instance.loadModel({
        onProgress: progress => hooks?.onProgress?.(toProgressInfo(progress)),
      })
    },

    async listModels(): Promise<ModelInfo[]> {
      return [
        {
          id: 'Xenova/moondream2',
          name: 'Moondream2 (1.6B)',
          provider: 'moondream-local',
          description: 'Compact 1.6B visual language model (~700 MB)',
          contextLength: 2048,
          capabilities: ['vision'],
          deprecated: false,
        },
      ]
    },
  },

  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'moondream-local:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config: MoondreamConfig) => {
          const model = config.model || 'Xenova/moondream2'
          if (!model) {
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
