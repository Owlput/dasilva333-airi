import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { WebLlmGenerateRequest } from '@proj-airi/inference-sdk/providers/web-llm'
import type { ChatProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'

import { DEFAULT_WEB_LLM_MODEL, WEB_LLM_MODELS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { getWebLlmProvider } from '@proj-airi/inference-web-llm/web-llm/client'
import { isApplePlatform, isStageTamagotchi, isStageWeb } from '@proj-airi/stage-shared'
import { detectWebGPU, isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'

import { defineProvider } from '../registry'
import { openAIChatChunk, openAIChatCompletion, SSE_DONE } from '../web-rwkv/format'

export interface WebLlmConfig {
  model?: string
  modelUrl?: string
  modelLib?: string
  temperature?: number
  topP?: number
  vramMB?: number
}

const webLlmFields = {
  // Curated MLC `model_id`, or a custom id when `modelUrl` is set.
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.web-llm.fields.model.label',
    descriptionKey: 'settings.pages.providers.provider.web-llm.fields.model.description',
    default: DEFAULT_WEB_LLM_MODEL,
  },
  // Custom Hugging Face weights URL (empty for curated `model_id`s).
  modelUrl: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.web-llm.fields.customRepo.label',
    descriptionKey: 'settings.pages.providers.provider.web-llm.fields.customRepo.description',
    placeholderKey: 'settings.pages.providers.provider.web-llm.fields.customRepo.placeholder',
    default: '',
  },
  // Custom `model_lib` WASM URL; required when `modelUrl` is set.
  modelLib: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.web-llm.fields.customWasm.label',
    descriptionKey: 'settings.pages.providers.provider.web-llm.fields.customWasm.description',
    placeholderKey: 'settings.pages.providers.provider.web-llm.fields.customWasm.placeholder',
    default: '',
  },
  // Sampling defaults kept by the settings form; the chat request may override them.
  // The WebLLM engine forwards temperature/top_p to the model without clamping, so the
  // slider spans the ranges the model cards document (temperature 0–2, nucleus 0–1).
  temperature: {
    control: 'range',
    labelKey: 'settings.pages.providers.provider.web-llm.fields.temperature.label',
    descriptionKey: 'settings.pages.providers.provider.web-llm.fields.temperature.description',
    min: 0,
    max: 2,
    step: 0.05,
    default: 0.7,
    section: 'advanced',
  },
  topP: {
    control: 'range',
    labelKey: 'settings.pages.providers.provider.web-llm.fields.topP.label',
    descriptionKey: 'settings.pages.providers.provider.web-llm.fields.topP.description',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.9,
    section: 'advanced',
  },
  // Estimated VRAM (MB) for the pre-allocation bookkeeping check.
  vramMB: {
    control: 'number',
    labelKey: 'settings.pages.providers.provider.web-llm.fields.field.vram-mb.label',
  },
} satisfies ProviderFormFields<WebLlmConfig>

interface OpenAIChatBody {
  messages?: Array<{ role: string, content: unknown }>
  model?: string
  stream?: boolean
  temperature?: number
  top_p?: number
  max_tokens?: number
}

/** Flatten OpenAI message content (string or text parts) to a plain string. */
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
 * Local WebLLM (WebGPU transformer) chat provider.
 * - Registered as an OpenAI-compatible `chat` provider for `streamText`/`generateText`.
 * - Needs a WebGPU-capable renderer; no WASM/CPU chat fallback.
 * - `fetch` intercepts `/chat/completions`, forwards the messages to the in-browser
 *   engine, and streams SSE (single JSON body when `stream` is false).
 * - Messages are consumed natively: the MLC engine applies the model's own chat template.
 */
export function createWebLlmChatProvider(config: WebLlmConfig = {}): ChatProvider {
  const defaultModelId = config.model || DEFAULT_WEB_LLM_MODEL

  return {
    chat: (model: string) => ({
      baseURL: 'http://web-llm/v1/',
      model: model || defaultModelId,
      headers: {},
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = (init?.body && typeof init.body === 'string'
          ? JSON.parse(init.body)
          : {}) as OpenAIChatBody
        // xsai passes the configured model through; an empty/absent value falls
        // back to the provider's default curated model.
        const modelId = body.model?.trim() || defaultModelId

        const engine = await getWebLlmProvider()
        // Activate on demand and re-activate when the requested model differs from
        // what's resident (the engine owns one model at a time).
        if (engine.state !== 'ready' || engine.loaded?.model !== modelId) {
          unwrapContractResult(await engine.activate({
            profileId: DEFAULT_PROVIDER_PROFILE_ID,
            model: modelId,
            modelUrl: config.modelUrl || undefined,
            modelLib: config.modelLib || undefined,
            vramMB: config.vramMB,
            signal: init?.signal ?? undefined,
          }))
        }

        const request: WebLlmGenerateRequest = {
          modelId,
          messages: (body.messages ?? []).map(m => ({
            role: m.role,
            content: messageText(m.content),
          })),
          ...(body.temperature != null
            ? { temperature: body.temperature }
            : {}),
          ...(body.top_p != null
            ? { topP: body.top_p }
            : {}),
          ...(body.max_tokens != null
            ? { maxTokens: body.max_tokens }
            : {}),
        }

        const id = `chatcmpl-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const encoder = new TextEncoder()

        if (body.stream) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { role: 'assistant' }, null)))
                for await (const item of engine.invoke(request, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: init?.signal ?? undefined })) {
                  // Every item but the last is a delta; the closing item repeats the
                  // whole answer, which this SSE client has already sent piecewise.
                  if (!item.done && item.value)
                    controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelId, { content: item.value }, null)))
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

        const text = await settle(engine.invoke(request, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: init?.signal ?? undefined }))
        // Token usage isn't tracked on the JS side (the worker owns the engine), so
        // usage counts are reported as 0 — same convention as the web-rwkv provider.
        return new Response(openAIChatCompletion(id, created, modelId, text, 0, 0), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    }),
  }
}

export const providerWebLlm = defineProvider<WebLlmConfig>({
  id: 'web-llm',
  name: 'WebLLM (Local, WebGPU)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.web-llm.title'),
  description: 'Built-in offline WebGPU transformer LLM (Ministral 3, Qwen 3.5, Phi 4) running in your browser.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.web-llm.description'),
  tasks: ['text-generation'],
  icon: 'i-solar:cpu-bolt-bold-duotone',
  requiresCredentials: false,
  // WebGPU-only: WebLLM runs on Desktop Electron (Tamagotchi) and desktop browsers with WebGPU.
  // iOS/iPadOS is strictly excluded to prevent WebKit OOM crashes and in favor of native Apple Core AI (ANE).
  isAvailableBy: () => (isStageTamagotchi() || (isStageWeb() && !isApplePlatform())) && isWebGPUSupported(),

  fields: webLlmFields,

  // The provider id and the engine id are the same here; declaring it keeps "the app
  // loads this engine" one question with one answer.
  engine: 'web-llm',

  /** The weights the engine ships, offered to the mind faculty's model picker. */
  taskModels: {
    consciousness: [
      { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', name: 'Llama 3.2 1B (Fast WebGPU)' },
      { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', name: 'Qwen 2.5 0.5B (Lightweight WebGPU)' },
      { id: 'SmolLM2-360M-Instruct-q4f16_1-MLC', name: 'SmolLM2 360M (Ultra-light WebGPU)' },
      { id: 'Llama-3-8B-Instruct-q4f32_1-MLC', name: 'Llama 3 8B (Quality WebGPU)' },
    ],
  },

  /** The chat layer sends a single system message to this vendor. */
  provides: [PROVIDER_SERVICES.singleSystemMessage],

  /** WebLLM keeps one library set per device, so the scope cannot answer per model. */
  cache: { store: 'web-llm' },

  createProvider(config) {
    return createWebLlmChatProvider(config)
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    // Offer the curated catalog plus the currently-configured custom repo (if
    // any). The model id is the MLC `model_id`; a custom repo is surfaced as a
    // separate entry so it can be selected from the consciousness dropdown.
    async listModels(config): Promise<ModelInfo[]> {
      const caps = await detectWebGPU().catch(() => null)
      const fp16Supported = caps ? caps.fp16Supported : true
      const candidateModels = fp16Supported
        ? WEB_LLM_MODELS
        : WEB_LLM_MODELS.filter(m => !m.fp16)
      const models = candidateModels.map(m => ({
        id: m.id,
        name: m.name,
        provider: 'web-llm',
        description: m.description,
        contextLength: 4096,
        deprecated: false,
      }))
      const customId = config.model || ''
      const customUrl = config.modelUrl || ''
      const isCurated = WEB_LLM_MODELS.some(m => m.id === customId)
      if (customId && customUrl && !isCurated) {
        models.push({
          id: customId,
          name: `${customId} (custom)`,
          provider: 'web-llm',
          description: 'Custom Hugging Face MLC model.',
          contextLength: 4096,
          deprecated: false,
        })
      }
      return models
    },
  },

  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'web-llm:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config: WebLlmConfig) => {
          const modelId = config.model || DEFAULT_WEB_LLM_MODEL
          const customUrl = config.modelUrl || ''
          const customLib = config.modelLib || ''
          const isCurated = WEB_LLM_MODELS.some(m => m.id === modelId)
          if (!modelId) {
            return {
              errors: [
                {
                  error: new Error('No model selected'),
                },
              ],
              reason: 'A model is required.',
              reasonKey: '',
              valid: false,
            }
          }
          if (!isCurated && customUrl && !customLib) {
            return {
              errors: [
                {
                  error: new Error('Custom model requires a model_lib WASM URL'),
                },
              ],
              reason: 'A custom Hugging Face model needs both a weights URL and a matching WASM library URL.',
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
