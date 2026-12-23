import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { ComposerTranslation } from 'vue-i18n'

import type { ProviderDefinition } from './definition'
import type { ProviderMetadata } from './types'
import type { ProviderValidationPlan } from './validation-plan'

import { merge } from '@moeru/std'
import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { listModels } from '@xsai/model'

import { getValidatorsOfProvider, validateProvider, validateProviderManual } from './validation-plan'

/**
 * Whether a constructed provider exposes a model catalog (`provider.model()`), checked
 * structurally: the app does not import the provider packages.
 */
function isModelProvider(provider: unknown): provider is { model: () => Parameters<typeof listModels>[0] } {
  return typeof provider === 'object'
    && provider !== null
    && 'model' in provider
    && typeof (provider as { model?: unknown }).model === 'function'
}

function getCategoryFromTasks(tasks: string[]): ProviderMetadata['category'] {
  if (tasks.some(task => [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ].includes(task.toLowerCase()))) {
    return 'transcription'
  }
  if (tasks.some(task => ['text-to-speech', 'speech', 'tts'].includes(task.toLowerCase()))) {
    return 'speech'
  }
  if (tasks.some(task => ['embed', 'embedding'].includes(task.toLowerCase()))) {
    return 'embed'
  }
  if (tasks.some(task => ['vision', 'image-to-text'].includes(task.toLowerCase()))) {
    return 'vision'
  }
  if (tasks.some(task => ['system1', 'system_one', 'system-one'].includes(task.toLowerCase()))) {
    return 'system1'
  }

  return 'chat'
}

function resolveEffectiveConfig(
  schemaDefaults: Record<string, unknown>,
  fallbackDefaults: (() => Record<string, unknown>) | undefined,
  config: unknown,
): Record<string, unknown> {
  const defaults = Object.keys(schemaDefaults).length > 0
    ? schemaDefaults
    : (fallbackDefaults?.() || {})
  const raw = (config && typeof config === 'object')
    ? (config as Record<string, unknown>)
    : {}
  const merged = merge(defaults, raw) as Record<string, unknown>
  if (typeof merged.baseUrl === 'string' && !merged.baseUrl.trim() && typeof defaults.baseUrl === 'string' && defaults.baseUrl.trim()) {
    merged.baseUrl = defaults.baseUrl
  }
  return merged
}

function declaredDefaults(definition: ProviderDefinition<unknown>) {
  // Start a new instance from the provider's declared field defaults.
  return defaultsFromFields(definition.fields as ProviderFormFields<unknown>)
}

function buildConfigValidationResult(plan: ProviderValidationPlan) {
  const invalidSteps = plan.steps.filter(step => step.kind === 'config' && step.status === 'invalid')
  if (invalidSteps.length === 0) {
    return {
      errors: [],
      reason: '',
      valid: true,
    }
  }

  const reasons = invalidSteps.map(step => step.reason).filter(Boolean)
  return {
    errors: invalidSteps.map(step => new Error(step.reason || `${step.id} is invalid`)),
    reason: reasons.join('; '),
    valid: false,
  }
}

function mapModelsToMetadataModels(providerId: string, models: unknown[]) {
  return models.map((model: unknown) => {
    const capabilities: string[] = Array.isArray(model.capabilities)
      ? [...model.capabilities]
      : []

    // Strict VLM detection based on explicit modalities (OpenRouter/Standard format)
    const inputModalities = model.input_modalities || model.architecture?.input_modalities || []
    const outputModalities = model.output_modalities || model.architecture?.output_modalities || []

    const hasVisionModality = model.architecture?.modality?.includes('image')
      || (inputModalities.includes('image') && outputModalities.includes('text'))

    const idLower = (model.id || '').toLowerCase()
    const nameLower = (model.name || model.display_name || '').toLowerCase()
    const matchesVisionPattern = /vision|image|\bvl\b|-vl|_vl|omni|\b4o\b|\b4\.5\b|pixtral|llava|internvl|florence|moondream|cogvlm|minicpm|gemini-1\.5|gemini-2|gemini-3|claude-3|claude-4/i.test(`${idLower} ${nameLower}`)

    const hasExplicitVisionCapability = Array.isArray(model.capabilities)
      ? model.capabilities.includes('vision')
      : model.capabilities?.vision === true

    const isVision = hasVisionModality || hasExplicitVisionCapability || matchesVisionPattern

    if (typeof localStorage !== 'undefined' && localStorage.getItem('airi:debug') === '1') {
      console.info(`[VLM Check] ${model.id}: input=[${inputModalities.join(', ')}] output=[${outputModalities.join(', ')}] modality=${model.architecture?.modality} isVision=${isVision}`)
    }

    if (isVision && !capabilities.includes('vision')) {
      capabilities.push('vision')
    }

    return {
      id: model.id,
      name: model.name || model.display_name || model.id,
      provider: providerId,
      description: model.description || '',
      contextLength: model.context_length || model.contextLength || 0,
      capabilities,
      deprecated: false,
    }
  })
}

function appendUniqueReason(reasons: string[], next: string) {
  if (!next)
    return
  if (!reasons.includes(next))
    reasons.push(next)
}

export function convertProviderDefinitionToMetadata(
  definition: ProviderDefinition<unknown>,
  t: ComposerTranslation,
  options: {
    fallbackDefaultOptions?: ProviderMetadata['defaultOptions']
  } = {},
): ProviderMetadata {
  const keyExtractor = (input: string): string => input
  const category = getCategoryFromTasks(definition.tasks)
  const schemaDefaults = declaredDefaults(definition)
  const allValidators = (definition.validators?.validateProvider || []).map(creator => creator({ t }))
  const hasManualValidators = allValidators.some(v => v.manualOnly)

  const business = definition.business?.({ t })
  const pricing = business?.pricing
  const deployment = business?.deployment
  const beginnerRecommended = business?.beginnerRecommended
  const consoleUrl = business?.consoleUrl

  return {
    id: definition.id,
    order: definition.order,
    category,
    tasks: definition.tasks,
    nameKey: definition.nameLocalize({ t: keyExtractor }),
    name: definition.name,
    descriptionKey: definition.descriptionLocalize({ t: keyExtractor }),
    description: definition.description,
    icon: definition.icon,
    iconColor: definition.iconColor,
    iconImage: definition.iconImage,
    isAvailableBy: definition.isAvailableBy,
    pricing,
    deployment,
    requiresCredentials: definition.requiresCredentials ?? (deployment === 'local'
      ? false
      : undefined),
    credentialParent: definition.credentialParent,
    requiresActivation: definition.requiresActivation,
    beginnerRecommended,
    consoleUrl,
    defaultOptions: () => {
      if (Object.keys(schemaDefaults).length > 0) {
        return { ...schemaDefaults }
      }

      return options.fallbackDefaultOptions?.() || {}
    },
    createProvider: async (config) => {
      const effectiveConfig = resolveEffectiveConfig(schemaDefaults, options.fallbackDefaultOptions, config)
      return await definition.createProvider(effectiveConfig as unknown) as unknown
    },
    capabilities: {
      listModels: definition.extraMethods?.listModels
        ? async (config) => {
          const effectiveConfig = resolveEffectiveConfig(schemaDefaults, options.fallbackDefaultOptions, config)
          const provider = await definition.createProvider(effectiveConfig as unknown)
          try {
            const models = await definition.extraMethods!.listModels!(effectiveConfig as unknown, provider)
            return mapModelsToMetadataModels(definition.id, models as unknown[])
          }
          finally {
            await (provider as { dispose?: () => Promise<void> | void }).dispose?.()
          }
        }
        : async (config) => {
          const effectiveConfig = resolveEffectiveConfig(schemaDefaults, options.fallbackDefaultOptions, config)
          const provider = await definition.createProvider(effectiveConfig as unknown)
          try {
            if (isModelProvider(provider)) {
              const models = await listModels(provider.model())
              return mapModelsToMetadataModels(definition.id, models as unknown[])
            }

            const baseUrl = typeof effectiveConfig.baseUrl === 'string'
              ? effectiveConfig.baseUrl.trim()
              : ''
            const apiKey = typeof effectiveConfig.apiKey === 'string'
              ? effectiveConfig.apiKey.trim()
              : ''
            if (!baseUrl)
              return []

            const models = await listModels({
              baseURL: baseUrl,
              ...(apiKey
                ? { apiKey }
                : {}),
            })
            return mapModelsToMetadataModels(definition.id, models as unknown[])
          }
          catch {
            return []
          }
          finally {
            await (provider as { dispose?: () => Promise<void> | void }).dispose?.()
          }
        },
      listVoices: definition.extraMethods?.listVoices
        ? async (config) => {
          const effectiveConfig = resolveEffectiveConfig(schemaDefaults, options.fallbackDefaultOptions, config)
          const provider = await definition.createProvider(effectiveConfig as unknown)
          try {
            return await definition.extraMethods!.listVoices!(effectiveConfig as unknown, provider)
          }
          finally {
            await (provider as { dispose?: () => Promise<void> | void }).dispose?.()
          }
        }
        : undefined,
      loadModel: definition.extraMethods?.loadModel
        ? async (config, hooks) => {
          const effectiveConfig = resolveEffectiveConfig(schemaDefaults, options.fallbackDefaultOptions, config)
          const provider = await definition.createProvider(effectiveConfig as unknown)
          try {
            await definition.extraMethods!.loadModel!(effectiveConfig as unknown, provider, hooks)
          }
          finally {
            await (provider as { dispose?: () => Promise<void> | void }).dispose?.()
          }
        }
        : undefined,
      // Speech vendors declare what their synthesis accepts; the speech store reads
      // these two flags to gate the SSML textarea and the pitch slider.
      supportsSSML: definition.capabilities?.speech?.supportsSSML,
      supportsPitch: definition.capabilities?.speech?.supportsPitch,
      acceptsUnlistedVoiceIds: definition.capabilities?.acceptsUnlistedVoiceIds,
    },
    validators: {
      validateProviderConfig: async (config) => {
        const plan = getValidatorsOfProvider({
          definition,
          config,
          schemaDefaults,
          contextOptions: { t },
        })

        // Run the config and provider validators only when required, skipping network
        // checks otherwise.
        if (plan.shouldValidate) {
          await validateProvider(plan, { t })
          const invalidSteps = plan.steps.filter(step => step.status === 'invalid')
          if (invalidSteps.length === 0) {
            return {
              errors: [],
              reason: '',
              valid: true,
            }
          }

          const reasons = invalidSteps.map(step => step.reason).filter(Boolean)
          const hasMissingBaseUrlError = reasons.some(reason => reason.includes('Base URL is required'))
          const defaultBaseUrl = typeof schemaDefaults.baseUrl === 'string'
            ? schemaDefaults.baseUrl.trim()
            : ''
          if (hasMissingBaseUrlError && defaultBaseUrl) {
            appendUniqueReason(reasons, `Default to ${defaultBaseUrl}.`)
          }

          const connectivityFailed = invalidSteps.some(step => step.id === 'openai-compatible:check-connectivity')
          if (connectivityFailed) {
            const troubleshooting = definition.business?.({ t })?.troubleshooting?.validators?.openaiCompatibleCheckConnectivity?.content || ''
            if (troubleshooting) {
              appendUniqueReason(reasons, troubleshooting)
            }
          }

          return {
            errors: invalidSteps.map(step => new Error(step.reason || `${step.id} is invalid`)),
            reason: reasons.join('; '),
            valid: false,
          }
        }

        await validateProvider(plan, { t })
        return buildConfigValidationResult(plan)
      },
      runManualValidation: hasManualValidators
        ? async (config) => {
          const plan = getValidatorsOfProvider({
            definition,
            config,
            schemaDefaults,
            contextOptions: { t },
          })

          const steps = await validateProviderManual(plan, { t })
          const invalidSteps = steps.filter(step => step.status === 'invalid')
          if (invalidSteps.length === 0) {
            return {
              errors: [],
              reason: '',
              valid: true,
            }
          }

          const reasons = invalidSteps.map(step => step.reason).filter(Boolean)
          return {
            errors: invalidSteps.map(step => new Error(step.reason || `${step.id} is invalid`)),
            reason: reasons.join('; '),
            valid: false,
          }
        }
        : undefined,
    },
    transcriptionFeatures: definition.capabilities?.transcription
      ? {
          supportsGenerate: definition.capabilities.transcription.generateOutput,
          supportsStreamOutput: definition.capabilities.transcription.streamOutput,
          supportsStreamInput: definition.capabilities.transcription.streamInput,
        }
      : undefined,
  }
}

export function convertProviderDefinitionsToMetadata(
  definitions: ProviderDefinition<unknown>[],
  t: ComposerTranslation,
  currentMetadata: Record<string, ProviderMetadata>,
) {
  const translated: Record<string, ProviderMetadata> = {}

  for (const definition of definitions) {
    translated[definition.id] = convertProviderDefinitionToMetadata(definition, t, {
      fallbackDefaultOptions: currentMetadata[definition.id]?.defaultOptions,
    })
  }

  return translated
}
