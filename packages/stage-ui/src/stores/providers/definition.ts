import type { ModelInfo, VoiceInfo } from './types'

/**
 * What the application may ask of a provider definition — and nothing else.
 *
 * A definition is data. It lives in `@proj-airi/provider-online` or
 * `@proj-airi/provider-local`, in a directory named after its id, and the app never
 * imports either package: a settings page, a store or a test is handed these objects
 * through `./catalog` and has to describe them without naming a vendor package.
 *
 * So this is a structural description, not the vendor-side generic. Each provider
 * package declares `ProviderDefinition<TConfig>` with its own precise config type;
 * that object is assignable here because every member below is what the converters
 * and the validation runner actually read. If you add a member to the vendor-side
 * definition and the app needs it, add it here too — that is the whole coupling.
 */

export type ProviderTranslation = (key: string, ...args: any[]) => string

/**
 * What a System-1 provider answers: one decision per question, with the confidence
 * the model reported.
 *
 * Declared here for the same reason as the rest of the file — the app calls these
 * providers but must not import the package that defines them. The shapes are the
 * wire contract, so they belong beside the structural definition, not in a vendor.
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
    hooks?: { onProgress?: (progress: any) => Promise<void> | void },
  ) => Promise<void>
}

/**
 * The config form's schema, as the converter reads it.
 *
 * A provider hands back a zod object. The app only ever `safeParse`s a field in
 * isolation to recover its default, and never trusts the parse result's payload
 * type, so the members stay loose on purpose: widening them to `$ZodType` here would
 * import the provider packages' schema library into the app for no gain.
 */
export interface ProviderDefinitionConfigSchema {
  shape?: Record<string, ProviderDefinitionFieldSchema>
  safeParse?: (input: unknown) => { success: boolean, data?: unknown }
}

export interface ProviderDefinitionFieldSchema {
  safeParse?: (input: unknown) => { success: boolean, data?: unknown }
  meta?: () => unknown
}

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
  createProviderConfig: (contextOptions: { t: ProviderTranslation }) => ProviderDefinitionConfigSchema
  createProvider: (config: TConfig) => unknown
  extraMethods?: ProviderDefinitionExtraMethods<TConfig>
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
