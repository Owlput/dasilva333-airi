import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { ProviderService } from '@proj-airi/inference-sdk/provider-services'
import type {
  ChatProvider,
  ChatProviderWithExtraOptions,
  EmbedProvider,
  EmbedProviderWithExtraOptions,
  ModelProvider,
  ModelProviderWithExtraOptions,
  SpeechProvider,
  SpeechProviderWithExtraOptions,
  TranscriptionProvider,
  TranscriptionProviderWithExtraOptions,
} from '@xsai-ext/providers/utils'
import type { ProgressInfo } from '@xsai-transformers/shared/types'
import type { MaybePromise } from 'clustr'

/**
 * Generic translation function signature for runtime-neutral provider definitions and validators.
 * Decouples provider metadata, schemas, and validators from framework-specific i18n libraries.
 */
export type ProviderTranslationFn = (key: string, ...args: any[]) => string

export interface System1Answer {
  type?: string
  choice?: string
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
  noul?: number
  legend?: Record<string, string>
}

export interface System1Response {
  answers: Record<string, System1Answer>
  usage?: {
    input_tokens: number
    output_tokens: number
  }
}

export interface System1Provider {
  systemOne: (state: string | object, questions: Record<string, any>, model?: string) => Promise<System1Response>
}

export type ProviderInstance
  = | ChatProvider
    | ChatProviderWithExtraOptions
    | EmbedProvider
    | EmbedProviderWithExtraOptions
    | SpeechProvider
    | SpeechProviderWithExtraOptions
    | TranscriptionProvider
    | TranscriptionProviderWithExtraOptions
    | ModelProvider
    | ModelProviderWithExtraOptions
    | System1Provider

export function isModelProvider(providerInstance: ProviderInstance): providerInstance is ModelProvider | ModelProviderWithExtraOptions {
  if ('model' in providerInstance && typeof providerInstance.model === 'function') {
    return true
  }

  return false
}

export interface ProviderExtraMethods<TConfig> {
  listModels?: (config: TConfig, provider: ProviderInstance) => Promise<ModelInfo[]>
  listVoices?: (config: TConfig, provider: ProviderInstance) => Promise<VoiceInfo[]>
  loadModel?: (config: TConfig, provider: ProviderInstance, hooks?: { onProgress?: (progress: ProgressInfo) => Promise<void> | void }) => Promise<void>
}

export interface ProviderValidationResult {
  errors: Array<{ error: unknown, errorKey?: string }>
  reason: string
  reasonKey: string
  valid: boolean
}

export interface ProviderValidatorSchedule {
  mode: 'once' | 'interval'
  intervalMs?: number
}

export interface ProviderConfigValidator<TConfig> {
  id: string
  name: string
  validator: (config: TConfig, contextOptions: { t: ProviderTranslationFn }) => MaybePromise<ProviderValidationResult>
  schedule?: ProviderValidatorSchedule
}

export interface ProviderRuntimeValidator<TConfig> {
  id: string
  name: string
  validator: (config: TConfig, provider: ProviderInstance, providerExtra: ProviderExtraMethods<TConfig>, contextOptions: { t: ProviderTranslationFn }) => MaybePromise<ProviderValidationResult>
  schedule?: ProviderValidatorSchedule
  /**
   * Excluded from automatic validation runs.
   * Use for costly checks that should only run on explicit user action.
   */
  manualOnly?: boolean
}

export interface ModelInfo {
  id: string
  name: string
  provider: string
  description?: string
  capabilities?: string[]
  contextLength?: number
  deprecated?: boolean
}

export interface VoiceInfo {
  id: string
  name: string
  provider: string
  compatibleModels?: string[]
  description?: string
  gender?: string
  deprecated?: boolean
  previewURL?: string
  /** Picker section for this voice. Absent draws one flat list. */
  group?: string
  /** The vendor's default voice; a picker may sort it first. */
  featured?: boolean
  /** Labels a picker may show beside the name. */
  traits?: string[]
  languages: {
    code: string
    title: string
  }[]
}

// eslint-disable-next-line ts/no-unnecessary-type-constraint
export interface ProviderDefinition<TConfig extends any = any> {
  id: string
  order?: number
  requiresCredentials?: boolean
  tasks: string[]
  nameLocalize: (ctx: { t: (input: string) => string }) => string // i18n key for provider name
  name: string // Default name (fallback)
  descriptionLocalize: (ctx: { t: (input: string) => string }) => string // i18n key for provider description
  description: string // Default description (fallback)
  /**
   * Iconify JSON icon name for the provider.
   *
   * Icons are available for most of the AI provides under @proj-airi/lobe-icons.
   */
  icon?: string
  iconColor?: string
  /**
   * In case of having image instead of icon, you can specify the image URL here.
   */
  iconImage?: string

  /**
   * Whether the provider is available; absent means always available.
   * `app-*` providers need desktop (Tauri), `web-*` providers need web and must not
   * import Node.js or Tauri; a provider may also need WebGPU, GPU memory or RAM.
   */
  isAvailableBy?: () => Promise<boolean> | boolean

  /**
   * The settings form: every variable of `TConfig`, and the control each needs.
   * Typed against `TConfig`, so a config variable without a description is a compile
   * error; defaults live in `spec.default`.
   */
  fields: ProviderFormFields<TConfig>

  createProvider: (config: TConfig) => MaybePromise<ProviderInstance>
  extraMethods?: ProviderExtraMethods<TConfig>
  /**
   * The on-device store that holds this provider's models.
   *
   * The cache overview links a scope to its providers from this, and the provider's
   * page finds its scope from it. A store id no definition names is ownerless.
   */
  cache?: {
    /** Registered `ModelStore` id, e.g. `transformers`, `native`, `laya`. */
    store: string
    /**
     * The substring `has`/`clear` match for one model, defaulting to the model id.
     *
     * Must appear in what the store wrote: Kokoro's ids are dtypes (`q8`) while the
     * file is `model_quantized.onnx`. Unique within the store's scope is enough.
     */
    key?: (modelId: string) => string | undefined
  }
  /**
   * The faculty this provider is the factory choice for, and its factory config.
   *
   * Read by `factorySafeDefaults()` in `stores/faculty-defaults.ts`.
   */
  defaults?: {
    /** Faculty ids this provider is the factory primary for (`consciousness`, `speech`, …). */
    primaryFor?: string[]
    /** Faculty ids this provider is the factory fallback for. */
    fallbackFor?: string[]
    /** The model a fresh profile selects. Falls back to the form field's `default`. */
    model?: string
    /** The voice a fresh profile selects. */
    voice?: string
  }
  /**
   * Services from `PROVIDER_SERVICES` this provider offers.
   *
   * A code path keys on the service, not on `id`; see `providerProvides()` in
   * `stores/providers/derived.ts`.
   */
  provides?: ReadonlyArray<ProviderService>
  /**
   * Streaming transcription for a vendor that holds its own socket.
   *
   * The hearing store reads it by provider id and calls it instead of the generation
   * path. Typed structurally so this package need not depend on the transcription client.
   */
  streamTranscription?: (options: any) => any
  validationRequiredWhen?: (config: TConfig) => boolean
  validators?: {
    validateConfig?: Array<(contextOptions: { t: ProviderTranslationFn }) => ProviderConfigValidator<TConfig>>
    validateProvider?: Array<(contextOptions: { t: ProviderTranslationFn }) => ProviderRuntimeValidator<TConfig>>
  }
  capabilities?: {
    transcription?: {
      protocol: 'websocket' | 'http'
      generateOutput: boolean
      streamOutput: boolean
      streamInput: boolean
    }
    /**
     * What the vendor's speech synthesis accepts beyond plain text. The speech store
     * reads both flags to decide settings controls: `supportsSSML` gates the SSML textarea,
     * `supportsPitch` gates the pitch slider.
     */
    speech?: {
      supportsSSML?: boolean
      supportsPitch?: boolean
    }
  }
  business?: (contextOptions: { t: ProviderTranslationFn }) => {
    pricing?: 'free' | 'paid'
    deployment?: 'local' | 'cloud'
    beginnerRecommended?: boolean
    consoleUrl?: string
    troubleshooting?: {
      validators?: {
        openaiCompatibleCheckConnectivity?: {
          label?: string
          content?: string
        }
      }
    }
  }
}

export enum ProviderValidationCheck {
  Health = 'health',
  Connectivity = 'connectivity',
  ModelList = 'model-list',
  ChatCompletions = 'chat-completions',
  Embeddings = 'embeddings',
  Speech = 'speech',
  Transcription = 'transcription',
  System1 = 'system1',
}
