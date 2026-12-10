import type { ChatProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'
import type { AppleCoreAITokenStreamEvent } from './bridge'

import { z } from 'zod'

import { defineProvider } from '../registry'
import { openAIChatChunk, openAIChatCompletion, SSE_DONE } from '../web-rwkv/format'
import { getAppleCoreAIBridge, requireAppleCoreAIBridge } from './bridge'

export const DEFAULT_APPLE_CORE_AI_MODEL = 'okayuji/Gemma-4-E2B-it-coreml-speculative'

const appleCoreAIConfigSchema = z.object({
  // The CoreML checkpoint the native plugin loads into the ANE.
  model: z
    .string()
    .default(DEFAULT_APPLE_CORE_AI_MODEL),
  // Compute units to target ('all' | 'cpuAndGPU' | 'cpuOnly').
  computeUnits: z
    .enum(['all', 'cpuAndGPU', 'cpuOnly'])
    .default('all'),
})

type AppleCoreAIConfig = z.input<typeof appleCoreAIConfigSchema>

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
  if (Array.isArray(content))
    return content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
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
 * Native Apple Silicon Core AI / CoreML Chat Provider.
 *
 * Runs locally on iOS/iPadOS/macOS via the native Swift Capacitor plugin
 * (`NativeAI`), offloading inference to Apple Neural Engine (ANE) and Metal GPU
 * with zero WebKit memory footprint.
 *
 * The native bridge is the host's (`./bridge`): this factory throws a message
 * naming `configureAppleCoreAIBridge` when the host has not installed it.
 */
export function createAppleCoreAIChatProvider(config: AppleCoreAIConfig = {}): ChatProvider {
  const defaultModelId = config.model || DEFAULT_APPLE_CORE_AI_MODEL

  return {
    chat: (model: string) => ({
      baseURL: 'http://apple-core-ai/v1/',
      model: model || defaultModelId,
      headers: {},
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = (init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : {}) as OpenAIChatBody
        const modelId = body.model?.trim() || defaultModelId
        const id = `chatcmpl-coreai-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const encoder = new TextEncoder()
        const bridge = requireAppleCoreAIBridge()

        // 1. Ensure model is downloaded, compiled, and loaded into RAM
        await bridge.ensureModelReady({
          modelId,
          computeUnits: config.computeUnits || 'all',
        })

        // 2. Format chat messages into prompt
        const formattedPrompt = buildGemmaPrompt(body.messages || [])
        const maxTokens = body.max_tokens || 512
        const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

        if (body.stream) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              let streamHandle: { stop: () => Promise<void> } | null = null

              // Send initial role delta
              controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { role: 'assistant' }, null)))

              // Handle abort signal
              const onAbort = async () => {
                if (streamHandle) {
                  await streamHandle.stop().catch(() => {})
                }
              }

              if (init?.signal) {
                init.signal.addEventListener('abort', onAbort, { once: true })
              }

              try {
                streamHandle = await bridge.generateStream(
                  {
                    requestId,
                    modelId,
                    prompt: formattedPrompt,
                    maxTokens,
                  },
                  (event: AppleCoreAITokenStreamEvent) => {
                    if (event.token) {
                      controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { content: event.token }, null)))
                    }

                    if (event.isFinished) {
                      controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, {}, event.finishReason || 'stop')))
                      controller.enqueue(encoder.encode(SSE_DONE))
                      controller.close()
                    }
                  },
                )
              }
              catch (error) {
                controller.error(error)
              }
              finally {
                if (init?.signal) {
                  init.signal.removeEventListener('abort', onAbort)
                }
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
        else {
          // Non-streaming fallback
          return new Promise<Response>((resolve, reject) => {
            let fullText = ''
            let tokenCount = 0

            bridge.generateStream(
              {
                requestId,
                modelId,
                prompt: formattedPrompt,
                maxTokens,
              },
              (event: AppleCoreAITokenStreamEvent) => {
                if (event.token) {
                  fullText += event.token
                  tokenCount += 1
                }
                if (event.isFinished) {
                  const responseBody = openAIChatCompletion(id, created, modelId, fullText, 10, tokenCount)
                  resolve(new Response(responseBody, {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  }))
                }
              },
            ).catch(reject)
          })
        }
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
  // Only the host can answer this: the bridge is the app's Capacitor plugin.
  isAvailableBy: () => getAppleCoreAIBridge()?.isNative() ?? false,

  createProviderConfig: () => appleCoreAIConfigSchema,

  createProvider(config) {
    return createAppleCoreAIChatProvider(config)
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async listModels(): Promise<ModelInfo[]> {
      return [{
        id: 'okayuji/Gemma-4-E2B-it-coreml-speculative',
        name: 'Gemma 4 E2B IT (Speculative CoreML)',
        provider: 'apple-core-ai',
        description: 'High-speed speculative instruction dialogue on Apple Neural Engine (~45+ tok/s).',
        contextLength: 4096,
        deprecated: false,
      }]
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
              errors: [{ error: new Error('No model configured') }],
              reason: 'A Core AI model is required.',
              reasonKey: '',
              valid: false,
            }
          }
          const bridge = getAppleCoreAIBridge()
          if (!bridge?.isNative()) {
            return {
              errors: [{ error: new Error('Native Apple Silicon engine unavailable') }],
              reason: 'Apple Core AI requires native Apple Silicon hardware (iOS/iPadOS native app).',
              reasonKey: '',
              valid: false,
            }
          }
          const isCached = await bridge.isModelCached(model)
          if (!isCached) {
            return {
              errors: [{ error: new Error('Model weights not downloaded') }],
              reason: 'Gemma 4 model weights must be downloaded before activating Apple Core AI.',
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
