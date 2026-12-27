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
export type ProviderTranslationFn = (key: string, ...args: unknown[]) => string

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
  systemOne: (state: string | object, questions: Record<string, unknown>, model?: string) => Promise<System1Response>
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
  /** What the vendor's speech output accepts, read from its own capabilities endpoint. */
  getSpeechCapabilities?: (config: TConfig, provider: ProviderInstance) => Promise<SpeechCapabilitiesInfo | null>
  loadModel?: (config: TConfig, provider: ProviderInstance, hooks?: { onProgress?: (progress: ProgressInfo) => Promise<void> | void }) => Promise<void>
}

/** Mirrors the application's `SpeechCapabilitiesInfo` without importing stage-ui. */
export interface SpeechCapabilitiesInfo {
  supportsPresets?: boolean
  supportsExpressionTags?: boolean
  supportsMannerisms?: boolean
  expressionTags?: Array<{ category: string, tag: string, description?: string }>
  mannerisms?: Array<{ id: string, label: string, description?: string }>
  supportsSSML?: boolean
  supportsPitch?: boolean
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
export interface ProviderDefinition<TConfig extends unknown = unknown> {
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
   * What a fresh profile of this provider starts with. A faculty binding is never
   * preseeded from it: the user chooses a provider, and the provider then chooses its
   * own model and voice.
   */
  defaults?: {
    /** The model a fresh profile selects. Falls back to the form field's `default`. */
    model?: string
    /** The voice a fresh profile selects. */
    voice?: string
  }
  /**
   * The provider whose stored credentials this one may run on, when the vendor issues
   * one key for several APIs. The host reads the parent's `apiKey` and nothing else.
   */
  credentialParent?: string
  /** Selecting a model prefetches it and marks the provider added; until then it reads unconfigured. */
  requiresActivation?: boolean
  /**
   * Whether configuring this provider is enough to say the app is set up. First-run
   * onboarding stops asking once one of these answers configured.
   */
  essential?: boolean
  /**
   * Whether the user must choose a model before the provider can run. Defaults to true;
   * a browser-native engine that has none declares `false`.
   */
  requiresModel?: boolean
  /**
   * The inference engine this provider runs on, when its id differs from the engine's.
   * The host loads and activates engines by this id, never by guessing from the provider.
   */
  engine?: string
  /**
   * Zero-shot voice cloning, for a provider that can learn a voice from a sample.
   * Either the localforage names its clones live under, or `viaServer` for a provider
   * that accepts the reference clip at its configured endpoint.
   */
  voiceClone?: {
    metaStore?: string
    blobStore?: string
    viaServer?: boolean
  }
  /**
   * Whether this provider's voices are saved as named profiles carrying their own effects,
   * rather than used as the raw provider + model + voice triple.
   */
  voiceProfiles?: boolean
  /**
   * The path a streaming synthesis request is made to, under the provider's configured
   * base URL. Absent means this provider has no streaming endpoint.
   */
  speechStreamPath?: string
  /**
   * The names an external catalog may use for this vendor, when they differ from its id.
   * Lets a catalog picker resolve a platform without naming providers in app code.
   */
  vendorAliases?: string[]
  /**
   * How this vendor serves generated images. A vendor that answers a plain HTTP GET
   * declares `imageUrl`; one the app reaches another way (a local server, an SDK) omits it
   * and the app uses that path instead.
   */
  artistry?: {
    imageUrl?: (request: {
      prompt: string
      width?: number
      height?: number
      model?: string
      seed?: number
      apiKey?: string
    }) => { url: string, headers?: Record<string, string> }
  }
  /**
   * Models this provider offers for one task, when that list is fixed rather than served.
   * Keyed by the settings category the picker belongs to (`system1`, `speech`, ...).
   */
  taskModels?: Record<string, Array<{ id: string, name: string, description?: string }>>
  /**
   * Voices this provider offers for one task, when that list is fixed rather than served.
   * Same keys as `taskModels`.
   */
  taskVoices?: Record<string, Array<{ id: string, name: string, group?: string, gender?: string, accent?: string, description?: string }>>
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
  streamTranscription?: (options: unknown) => unknown
  /**
   * One-shot transcription for a vendor whose HTTP shape differs from the shared path:
   * the definition owns the request, the store only supplies the clip and reads the text
   * back out. Absent means the store's own request applies.
   */
  transcribeAudio?: (request: {
    file: Blob
    model: string
    config: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<{ text: string }>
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
     * `supportsPitch` gates the pitch slider. Either may be a function of the selected
     * model id, for a vendor whose models differ.
     */
    speech?: {
      supportsSSML?: boolean | ((modelId: string) => boolean)
      supportsPitch?: boolean | ((modelId: string) => boolean)
    }
    /** The vendor accepts a voice id it does not list, so a typed id is a usable voice. */
    acceptsUnlistedVoiceIds?: boolean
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
