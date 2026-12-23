import type { WebRwkvGenerateRequest } from '@proj-airi/inference-sdk/contract'
import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { ChatProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'
import type { ChatMessage } from './format'

import { DEFAULT_WEB_RWKV_MODEL, WEB_RWKV_MODELS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { getWebRwkvProvider, resolveWebRwkvQuantization } from '@proj-airi/inference-web-rwkv/web-rwkv/client'
import { isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'

import { defineProvider } from '../registry'
import { buildRwkvPrompt, createThinkPrefixStripper, openAIChatChunk, openAIChatCompletion, SSE_DONE } from './format'

export { buildRwkvPrompt, createThinkPrefixStripper } from './format'

export interface WebRwkvConfig {
  model?: string
  vocab?: string
  enableG1Prefill?: boolean
  quantization?: 'none' | 'nf4' | 'int8'
}

const webRwkvFields = {
  // Model `.safetensors` URL; the engine reads it in web-rwkv layout.
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.web-rwkv.fields.model.label',
    descriptionKey: 'settings.pages.providers.provider.web-rwkv.fields.model.description',
    default: DEFAULT_WEB_RWKV_MODEL,
  },
  // Tokenizer vocab URL. Empty means the worker's bundled RWKV World vocab.
  vocab: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.web-rwkv.fields.vocab.label',
    descriptionKey: 'settings.pages.providers.provider.web-rwkv.fields.vocab.description',
    placeholderKey: 'settings.pages.providers.provider.web-rwkv.fields.vocab.placeholder',
    default: '',
  },
  // RWKV-7 G1 reasoning prefill & prefix stripping.
  enableG1Prefill: {
    control: 'checkbox',
    labelKey: 'settings.pages.providers.provider.web-rwkv.fields.enableG1Prefill.label',
    descriptionKey: 'settings.pages.providers.provider.web-rwkv.fields.enableG1Prefill.description',
    default: false,
    section: 'advanced',
  },
  // Quantization precision mode: 'none' (FP16), 'nf4', 'int8'.
  quantization: {
    control: 'select',
    labelKey: 'settings.pages.providers.provider.web-rwkv.fields.field.quantization.label',
    options: [
      { labelKey: 'settings.pages.providers.provider.web-rwkv.fields.field.quantization.options.none', value: 'none' },
      { labelKey: 'settings.pages.providers.provider.web-rwkv.fields.field.quantization.options.nf4', value: 'nf4' },
      { labelKey: 'settings.pages.providers.provider.web-rwkv.fields.field.quantization.options.int8', value: 'int8' },
    ],
    default: 'none',
  },
} satisfies ProviderFormFields<WebRwkvConfig>

// NucleusSampler penalty defaults matching the upstream web-rwkv-wasm usage
// (presence, count, decay). Sampling temperature / top_p come from the request.
const DEFAULT_PRESENCE_PENALTY = 0.4
const DEFAULT_COUNT_PENALTY = 0.4
const DEFAULT_PENALTY_DECAY = 0.996
const DEFAULT_MAX_TOKENS = 512

interface OpenAIChatBody {
  messages?: ChatMessage[]
  model?: string
  stream?: boolean
  temperature?: number
  top_p?: number
  max_tokens?: number
  presence_penalty?: number
}

/**
 * Local web-rwkv (WebGPU RWKV) chat provider.
 * - Registered as an OpenAI-compatible `chat` provider for `streamText`/`generateText`.
 * - Needs a WebGPU-capable renderer; no WASM fallback.
 * - `fetch` intercepts `/chat/completions`, builds an RWKV "World" prompt from the
 *   messages, and streams SSE (single JSON body when `stream` is false).
 */
export function createWebRwkvChatProvider(config: WebRwkvConfig = {}): ChatProvider {
  const defaultModelUrl = config.model || DEFAULT_WEB_RWKV_MODEL
  const vocabUrl = config.vocab || undefined
  const enableG1Prefill = config.enableG1Prefill === true
  const quantization = config.quantization ?? 'none'

  return {
    chat: (model: string) => ({
      baseURL: 'http://web-rwkv/v1/',
      model: model || defaultModelUrl,
      headers: {},
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = (init?.body && typeof init.body === 'string'
          ? JSON.parse(init.body)
          : {}) as OpenAIChatBody
        let modelUrl = body.model || model || defaultModelUrl
        if (modelUrl === 'https' || !modelUrl.startsWith('http')) {
          modelUrl = defaultModelUrl
        }
        const prompt = buildRwkvPrompt(body.messages ?? [], { enableG1Prefill })

        const engine = await getWebRwkvProvider()
        // Activate on demand and re-activate when the selected model/vocab/quantization
        // differs from what's loaded (the engine is a singleton shared across requests).
        // G1 catalog models resolve quant to FP16 (quant kernels garble G1 output).
        const effectiveQuantization = resolveWebRwkvQuantization(modelUrl, quantization)
        if (engine.state !== 'ready'
          || engine.loaded?.model !== modelUrl
          || engine.loaded?.vocab !== (vocabUrl ?? '')
          || engine.loaded?.quantization !== effectiveQuantization) {
          unwrapContractResult(await engine.activate({
            profileId: DEFAULT_PROVIDER_PROFILE_ID,
            model: modelUrl,
            vocab: vocabUrl,
            quantization,
            signal: init?.signal ?? undefined,
          }))
        }

        const request: WebRwkvGenerateRequest = {
          prompt,
          maxTokens: body.max_tokens ?? DEFAULT_MAX_TOKENS,
          temperature: body.temperature ?? 1.0,
          topP: body.top_p ?? 0.5,
          presencePenalty: body.presence_penalty ?? DEFAULT_PRESENCE_PENALTY,
          countPenalty: DEFAULT_COUNT_PENALTY,
          penaltyDecay: DEFAULT_PENALTY_DECAY,
        }

        const id = `chatcmpl-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const encoder = new TextEncoder()

        if (body.stream) {
          // Drops the leftover `>` the model emits to close the fake-think prefill
          // (see buildRwkvPrompt / createThinkPrefixStripper). Stateful — one per stream.
          const stripThinkPrefix = enableG1Prefill
            ? createThinkPrefixStripper()
            : (text: string) => text
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelUrl, { role: 'assistant' }, null)))
                for await (const item of engine.invoke(request, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: init?.signal ?? undefined })) {
                  // Every item but the last is a delta; the closing item repeats the
                  // whole answer, which this SSE client has already sent piecewise.
                  if (!item.done) {
                    const content = stripThinkPrefix(item.value)
                    if (content)
                      controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelUrl, { content }, null)))
                  }
                }
                controller.enqueue(encoder.encode(openAIChatChunk(id, created, modelUrl, {}, 'stop')))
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
        // Drop the fake-think prefill's leftover `>` (see buildRwkvPrompt). Token
        // usage isn't tracked on the JS side (the worker owns tokenization), so
        // usage counts are reported as 0.
        const content = enableG1Prefill
          ? createThinkPrefixStripper()(text)
          : text
        return new Response(openAIChatCompletion(id, created, modelUrl, content, 0, 0), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    }),
  }
}

export const providerWebRwkv = defineProvider<WebRwkvConfig>({
  id: 'web-rwkv',
  name: 'RWKV (Local, WebGPU)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.web-rwkv.title'),
  description: 'Local RWKV-7 language model running in your browser via WebGPU.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.web-rwkv.description'),
  tasks: ['text-generation'],
  icon: 'i-solar:cpu-bolt-bold-duotone',
  requiresCredentials: false,
  // WebGPU-only: web-rwkv has no WASM/CPU backend, so hide it where WebGPU is
  // unavailable. Works in Electron (Chromium) as well as WebGPU browsers.
  isAvailableBy: () => isWebGPUSupported(),

  fields: webRwkvFields,

  // The provider id and the engine id are the same here; declaring it keeps "the app
  // loads this engine" one question with one answer.
  engine: 'web-rwkv',

  /** The checkpoints the engine ships, offered to the mind faculty's model picker. */
  taskModels: {
    consciousness: [
      { id: 'RWKV-7-0.1B-World', name: 'RWKV-7 0.1B (Ultra-fast WebGPU)' },
      { id: 'RWKV-7-0.4B-World', name: 'RWKV-7 0.4B (Balanced WebGPU)' },
      { id: 'RWKV-7-1.5B-World', name: 'RWKV-7 1.5B (High-capacity WebGPU)' },
    ],
  },

  /** The engine answers `stateDelta` for turn salience while resident. */
  provides: [PROVIDER_SERVICES.salienceProbe],

  /** Single-slot: one OPFS entry, whichever checkpoint was loaded last. */
  cache: { store: 'web-rwkv' },

  createProvider(config) {
    return createWebRwkvChatProvider(config)
  },

  validationRequiredWhen() {
    return false
  },

  extraMethods: {
    async listModels(config): Promise<ModelInfo[]> {
      const models = WEB_RWKV_MODELS.map(m => ({
        id: m.id,
        name: m.name,
        provider: 'web-rwkv',
        description: `${m.badge} · ${m.description}`,
        contextLength: 8192,
        deprecated: false,
      }))
      const url = config.model || DEFAULT_WEB_RWKV_MODEL
      if (!WEB_RWKV_MODELS.some(m => m.id === url)) {
        models.push({
          id: url,
          name: 'RWKV (custom URL)',
          provider: 'web-rwkv',
          description: 'Custom web-rwkv model URL.',
          contextLength: 8192,
          deprecated: false,
        })
      }
      return models
    },
  },

  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'web-rwkv:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config: WebRwkvConfig) => {
          const url = config.model || DEFAULT_WEB_RWKV_MODEL
          if (!url) {
            return {
              errors: [
                {
                  error: new Error('No model URL configured'),
                },
              ],
              reason: 'A model URL is required.',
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
