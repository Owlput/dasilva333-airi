import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { ChatProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'

import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'

import { defineProvider } from '../registry'
import { openAIChatChunk, openAIChatCompletion, SSE_DONE } from '../web-rwkv/format'
import { getAppleCoreAIBridge } from './bridge'
import { DEFAULT_APPLE_CORE_AI_MODEL, getAppleCoreAIProvider } from './engine'

export { DEFAULT_APPLE_CORE_AI_MODEL }

export interface AppleCoreAIConfig {
  model?: string
  computeUnits?: 'all' | 'cpuAndGPU' | 'cpuOnly'
}

const appleCoreAIFields = {
  // The CoreML checkpoint the native plugin loads into the ANE.
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.apple-core-ai.fields.field.model.label',
    default: DEFAULT_APPLE_CORE_AI_MODEL,
  },
  // Compute units to target ('all' | 'cpuAndGPU' | 'cpuOnly').
  computeUnits: {
    control: 'select',
    labelKey: 'settings.pages.providers.provider.apple-core-ai.fields.field.compute-units.label',
    options: [
      { labelKey: 'settings.pages.providers.provider.apple-core-ai.fields.field.compute-units.options.all', value: 'all' },
      { labelKey: 'settings.pages.providers.provider.apple-core-ai.fields.field.compute-units.options.cpuAndGPU', value: 'cpuAndGPU' },
      { labelKey: 'settings.pages.providers.provider.apple-core-ai.fields.field.compute-units.options.cpuOnly', value: 'cpuOnly' },
    ],
    default: 'all',
  },
} satisfies ProviderFormFields<AppleCoreAIConfig>

interface OpenAIChatBody {
  messages?: Array<{ role: string, content: unknown }>
  model?: string
  stream?: boolean
  temperature?: number
  top_p?: number
  max_tokens?: number
}

/** Flatten OpenAI message content to a clean string. */
function messageText(content: unknown): string {
  if (typeof content === 'string')
    return content
  if (Array.isArray(content)) {
    return content.map(part => (typeof part?.text === 'string'
      ? part.text
      : '')).join('')
  }
  return ''
}

/**
 * Formats standard chat messages into a clean prompt string for Gemma / Core AI models.
 */
function buildGemmaPrompt(messages: Array<{ role: string, content: unknown }>): string {
  let prompt = ''
  for (const msg of messages) {
    const text = messageText(msg.content).trim()
    if (!text)
      continue

    if (msg.role === 'system') {
      prompt += `<start_of_turn>system\n${text}<end_of_turn>\n`
    }
    else if (msg.role === 'user') {
      prompt += `<start_of_turn>user\n${text}<end_of_turn>\n`
    }
    else if (msg.role === 'assistant') {
      prompt += `<start_of_turn>assistant\n${text}<end_of_turn>\n`
    }
    else {
      prompt += `${msg.role}: ${text}\n`
    }
  }

  prompt += '<start_of_turn>assistant\n'
  return prompt
}

/**
 * Apple Core AI / CoreML chat provider. Runs on iOS/iPadOS through the
 * native Swift Capacitor plugin via the local Apple Core AI engine.
 */
export function createAppleCoreAIChatProvider(config: AppleCoreAIConfig = {}): ChatProvider {
  const defaultModelId = config.model || DEFAULT_APPLE_CORE_AI_MODEL

  return {
    chat: (model: string) => ({
      baseURL: 'http://apple-core-ai/v1/',
      model: model || defaultModelId,
      headers: {},
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = (init?.body && typeof init.body === 'string'
          ? JSON.parse(init.body)
          : {}) as OpenAIChatBody
        const modelId = body.model?.trim() || defaultModelId
        const id = `chatcmpl-coreai-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const encoder = new TextEncoder()
        const engine = getAppleCoreAIProvider()
        const formattedPrompt = buildGemmaPrompt(body.messages || [])
        const maxTokens = body.max_tokens || 512
        const request = {
          prompt: formattedPrompt,
          model: modelId,
          maxTokens,
          temperature: body.temperature,
          topP: body.top_p,
          computeUnits: config.computeUnits,
        }

        if (body.stream) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { role: 'assistant' }, null)))

                for await (const item of engine.invoke(request, {
                  profileId: DEFAULT_PROVIDER_PROFILE_ID,
                  signal: init?.signal ?? undefined,
                })) {
                  if (item.done) {
                    controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, {}, 'stop')))
                    controller.enqueue(encoder.encode(SSE_DONE))
                    controller.close()
                  }
                  else if (item.value) {
                    controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { content: item.value }, null)))
                  }
                }
              }
              catch (error) {
                controller.error(error)
              }
            },
          })

          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
            },
          })
        }

        let fullText = ''
        let tokenCount = 0
        for await (const item of engine.invoke(request, {
          profileId: DEFAULT_PROVIDER_PROFILE_ID,
          signal: init?.signal ?? undefined,
        })) {
          if (item.done) {
            fullText = item.value
          }
          else if (item.value) {
            fullText += item.value
            tokenCount += 1
          }
        }

        return new Response(openAIChatCompletion(id, created, modelId, fullText, 10, tokenCount), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    }),
  }
}

export const providerAppleCoreAI = defineProvider<AppleCoreAIConfig>({
  id: 'apple-core-ai',
  name: 'Apple Core AI (On-Device)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.apple-core-ai.title'),
  description: 'Hardware-accelerated on-device neural intelligence via Apple Neural Engine (ANE) and Metal GPU.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.apple-core-ai.description'),
  tasks: ['text-generation'],
  icon: 'i-solar:cpu-bolt-bold-duotone',
  requiresCredentials: false,
  // provider-local installs the bridge from NativeAI on an Apple-native target;
  // every other platform stays unavailable.
  isAvailableBy: () => getAppleCoreAIBridge()?.isNative() ?? false,

  fields: appleCoreAIFields,

  engine: 'apple-core-ai',

  // The weights are not on the device until the user picks a model, so this provider
  // reads unconfigured before that.
  requiresActivation: true,

  /** CoreML assets, held by the platform rather than a browser cache. */
  cache: { store: 'native' },

  taskModels: {
    consciousness: [
      {
        id: DEFAULT_APPLE_CORE_AI_MODEL,
        name: 'Gemma 4 E2B IT (Speculative CoreML)',
        description: 'High-speed speculative instruction dialogue on Apple Neural Engine (~45+ tok/s).',
      },
    ],
  },

  createProvider(config) {
    return createAppleCoreAIChatProvider(config)
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async listModels(): Promise<ModelInfo[]> {
      return [
        {
          id: 'okayuji/Gemma-4-E2B-it-coreml-speculative',
          name: 'Gemma 4 E2B IT (Speculative CoreML)',
          provider: 'apple-core-ai',
          description: 'High-speed speculative instruction dialogue on Apple Neural Engine (~45+ tok/s).',
          contextLength: 4096,
          deprecated: false,
        },
      ]
    },
  },

  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'apple-core-ai:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config: AppleCoreAIConfig) => {
          const model = config.model || DEFAULT_APPLE_CORE_AI_MODEL
          if (!model) {
            return {
              errors: [
                {
                  error: new Error('No model configured'),
                },
              ],
              reason: 'A Core AI model is required.',
              reasonKey: '',
              valid: false,
            }
          }
          const bridge = getAppleCoreAIBridge()
          if (!bridge?.isNative()) {
            return {
              errors: [
                {
                  error: new Error('Native Apple Silicon engine unavailable'),
                },
              ],
              reason: 'Apple Core AI requires native Apple Silicon hardware (iOS/iPadOS native app).',
              reasonKey: '',
              valid: false,
            }
          }
          const isCached = await bridge.isModelCached(model)
          if (!isCached) {
            return {
              errors: [
                {
                  error: new Error('Model weights not downloaded'),
                },
              ],
              reason: 'Gemma 4 model weights must be downloaded before activating Apple Core AI.',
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
