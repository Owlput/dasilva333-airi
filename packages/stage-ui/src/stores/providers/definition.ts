import type { ProviderFieldSpec } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo, VoiceInfo } from './types'

/**
 * What the app may ask of a provider definition, as the catalogue hands it over. Add a
 * member here when the app needs one from a vendor definition.
 */

export type ProviderTranslation = (key: string, ...args: any[]) => string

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
  systemOne: (state: string | object, questions: Record<string, any>, model?: string) => Promise<System1Response>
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

export interface ProviderDefinitionConfigValidator<TConfig = any> {
  id: string
  name: string
  validator: (
    config: TConfig,
    contextOptions: ProviderDefinitionValidationContext,
  ) => ProviderDefinitionValidationResult | Promise<ProviderDefinitionValidationResult>
  schedule?: ProviderDefinitionValidatorSchedule
}

export interface ProviderDefinitionRuntimeValidator<TConfig = any> {
  id: string
  name: string
  validator: (
    config: TConfig,
    provider: any,
    providerExtra: ProviderDefinitionExtraMethods<TConfig>,
    contextOptions: ProviderDefinitionValidationContext,
  ) => ProviderDefinitionValidationResult | Promise<ProviderDefinitionValidationResult>
  schedule?: ProviderDefinitionValidatorSchedule
  /** Excluded from automatic validation runs; only an explicit user action runs it. */
  manualOnly?: boolean
}

export interface ProviderDefinitionExtraMethods<TConfig = any> {
  listModels?: (config: TConfig, provider: any) => Promise<ModelInfo[]>
  listVoices?: (config: TConfig, provider: any) => Promise<VoiceInfo[]>
  loadModel?: (
    config: TConfig,
    provider: any,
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
  supportsSSML?: boolean
  supportsPitch?: boolean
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
export interface ProviderDefinition<TConfig = any> {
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
  /** The faculty this provider is the factory choice for. Read by `factorySafeDefaults()`. */
  defaults?: {
    primaryFor?: string[]
    fallbackFor?: string[]
    model?: string
    voice?: string
  }
  /** Services from `PROVIDER_SERVICES`. Read with `providerProvides()`. */
  provides?: ReadonlyArray<string>
  /**
   * Streaming transcription for a vendor with its own socket. Read by the hearing
   * store by provider id; typed structurally.
   */
  streamTranscription?: (options: any) => any
  validationRequiredWhen?: (config: TConfig) => boolean
  validators?: {
    validateConfig?: Array<(contextOptions: { t: ProviderTranslation }) => ProviderDefinitionConfigValidator<TConfig>>
    validateProvider?: Array<(contextOptions: { t: ProviderTranslation }) => ProviderDefinitionRuntimeValidator<TConfig>>
  }
  capabilities?: {
    speech?: ProviderDefinitionSpeechCapabilities
    transcription?: ProviderDefinitionTranscriptionCapabilities
  }
  business?: (contextOptions: { t: ProviderTranslation }) => ProviderDefinitionBusiness
}
