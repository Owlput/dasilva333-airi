import type { ProviderFieldSpec } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo, SpeechCapabilitiesInfo, VoiceInfo } from './types'

/**
 * What the app may ask of a provider definition, as the catalogue hands it over. Add a
 * member here when the app needs one from a vendor definition.
 */

export type ProviderTranslation = (key: string, ...args: unknown[]) => string

/**
 * What a System-1 provider answers: one decision per question with the confidence the
 * model reported.
 */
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

/** A config validator's answer. `reasonKey` is optional: older validators omit it. */
export interface ProviderDefinitionValidationResult {
  errors: Array<{ error: unknown, errorKey?: string }>
  reason: string
  reasonKey?: string
  valid: boolean
}

export interface ProviderDefinitionValidatorSchedule {
  mode: 'once' | 'interval'
  intervalMs?: number
}

export interface ProviderDefinitionValidationContext {
  t: ProviderTranslation
  validationCache?: Map<string, unknown>
}

export interface ProviderDefinitionConfigValidator<TConfig = unknown> {
  id: string
  name: string
  validator: (
    config: TConfig,
    contextOptions: ProviderDefinitionValidationContext,
  ) => ProviderDefinitionValidationResult | Promise<ProviderDefinitionValidationResult>
  schedule?: ProviderDefinitionValidatorSchedule
}

export interface ProviderDefinitionRuntimeValidator<TConfig = unknown> {
  id: string
  name: string
  validator: (
    config: TConfig,
    provider: unknown,
    providerExtra: ProviderDefinitionExtraMethods<TConfig>,
    contextOptions: ProviderDefinitionValidationContext,
  ) => ProviderDefinitionValidationResult | Promise<ProviderDefinitionValidationResult>
  schedule?: ProviderDefinitionValidatorSchedule
  /** Excluded from automatic validation runs; only an explicit user action runs it. */
  manualOnly?: boolean
}

export interface ProviderDefinitionExtraMethods<TConfig = unknown> {
  listModels?: (config: TConfig, provider: unknown) => Promise<ModelInfo[]>
  listVoices?: (config: TConfig, provider: unknown) => Promise<VoiceInfo[]>
  getSpeechCapabilities?: (config: TConfig, provider: unknown) => Promise<SpeechCapabilitiesInfo | null>
  loadModel?: (
    config: TConfig,
    provider: unknown,
    hooks?: { onProgress?: (progress: ModelLoadProgress) => Promise<void> | void },
  ) => Promise<void>
}

/**
 * Progress events from `extraMethods.loadModel`, shaped like the transformers.js union;
 * declared here so this package need not import it.
 */
export type ModelLoadProgress
  = | { status: 'initiate', file: string, name: string }
    | { status: 'download', file: string, name: string }
    | { status: 'progress', file: string, name: string, progress: number, loaded: number, total: number }
    | { status: 'done', file: string, name: string }
    | { status: 'ready', model: string, task: string }

export interface ProviderDefinitionBusiness {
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

export interface ProviderDefinitionSpeechCapabilities {
  /** A function when the vendor's models differ; read with the selected model id. */
  supportsSSML?: boolean | ((modelId: string) => boolean)
  supportsPitch?: boolean | ((modelId: string) => boolean)
}

export interface ProviderDefinitionTranscriptionCapabilities {
  protocol: 'websocket' | 'http'
  generateOutput: boolean
  streamOutput: boolean
  streamInput: boolean
}

/**
 * One provider as the application sees it. `fields` is the only description of its
 * settings: one spec per config variable with its control and i18n keys, mapped over
 * `ProviderFormFields<TConfig>`.
 */
export interface ProviderDefinition<TConfig = unknown> {
  id: string
  order?: number
  requiresCredentials?: boolean
  tasks: string[]
  nameLocalize: (ctx: { t: (input: string) => string }) => string
  name: string
  descriptionLocalize: (ctx: { t: (input: string) => string }) => string
  description: string
  icon?: string
  iconColor?: string
  iconImage?: string
  isAvailableBy?: () => Promise<boolean> | boolean
  fields: Record<string, ProviderFieldSpec>
  createProvider: (config: TConfig) => unknown
  extraMethods?: ProviderDefinitionExtraMethods<TConfig>
  /**
   * The store holding this provider's models: a registered `ModelStore.id`, and the
   * substring `has`/`clear` match for one model (defaults to the model id).
   */
  cache?: {
    store: string
    key?: (modelId: string) => string | undefined
  }
  /** What a fresh profile of this provider starts with. Never seeds a faculty binding. */
  defaults?: {
    model?: string
    voice?: string
  }
  /**
   * The provider whose stored credentials this one may run on, when the vendor issues
   * one key for several APIs. The app only reads the parent's `apiKey`; it never asks
   * which vendor either id belongs to.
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
   * The app loads and activates engines by this id, never by guessing from the provider.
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
  /** Services from `PROVIDER_SERVICES`. Read with `providerProvides()`. */
  provides?: ReadonlyArray<string>
  /**
   * Streaming transcription for a vendor with its own socket. Read by the hearing
   * store by provider id; typed structurally.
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
    validateConfig?: Array<(contextOptions: { t: ProviderTranslation }) => ProviderDefinitionConfigValidator<TConfig>>
    validateProvider?: Array<(contextOptions: { t: ProviderTranslation }) => ProviderDefinitionRuntimeValidator<TConfig>>
  }
  capabilities?: {
    speech?: ProviderDefinitionSpeechCapabilities
    transcription?: ProviderDefinitionTranscriptionCapabilities
    /** The vendor accepts a voice id it does not list, so a typed id is a usable voice. */
    acceptsUnlistedVoiceIds?: boolean
  }
  business?: (contextOptions: { t: ProviderTranslation }) => ProviderDefinitionBusiness
}
