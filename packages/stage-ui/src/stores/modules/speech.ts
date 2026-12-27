import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { BracketAction, VoiceInfo, VoiceProfile } from '../providers'

import { errorMessageFrom } from '@moeru/std'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { refManualReset } from '@vueuse/core'
import { generateSpeech } from '@xsai/generate-speech'
import { defineStore, storeToRefs } from 'pinia'
import { computed, watch } from 'vue'
import { toXml } from 'xast-util-to-xml'
import { x } from 'xastscript'

import { pullProviderCatalogueIfRegistered } from '../../libs/inference/catalogue'
import { useOnboardingStore } from '../onboarding'
import { useProactivityStore } from '../proactivity'
import { useProvidersStore } from '../providers'
import { providerProvides } from '../providers/derived'
import { ProviderNotConfiguredError } from '../providers/selection'

export function toSignedPercent(value: number): string {
  if (value > 0)
    return `+${value}%`
  if (value < 0)
    return `-${Math.abs(value)}%`
  return '0%'
}

/**
 * A stored voice id must remain usable before its provider catalogue is fetched.
 * The picker loads voices lazily, but synthesis (including after a reload) only
 * receives this store's resolved VoiceInfo and skips when it is missing. Keep a
 * placeholder for a provider whose list we have not loaded yet; a loaded list
 * that does not contain the id still means the choice is invalid.
 */
export function resolveSpeechVoice(
  provider: string,
  voiceId: string,
  voices: VoiceInfo[] | undefined,
  acceptsUnlisted: boolean,
): VoiceInfo | undefined {
  if (!voiceId)
    return undefined

  const listed = voices?.find(voice => voice.id === voiceId)
  if (listed)
    return listed
  if (!provider || (!acceptsUnlisted && voices !== undefined))
    return undefined

  return {
    id: voiceId,
    name: voiceId,
    description: voiceId,
    previewURL: '',
    languages: [{ code: 'en', title: 'English' }],
    provider,
    gender: 'neutral',
  }
}

export const useSpeechStore = defineStore('speech', () => {
  const providersStore = useProvidersStore()
  const onboardingStore = useOnboardingStore()
  const { allAudioSpeechProvidersMetadata } = storeToRefs(providersStore)

  // State
  // Blank means the user has not chosen a speech provider. Nothing preselects one, so a
  // synthesis attempt reports the gap instead of speaking with a provider nobody chose.
  const activeSpeechProvider = useLocalStorageManualReset<string>('settings/speech/active-provider', '')
  const activeSpeechModel = useLocalStorageManualReset<string>('settings/speech/active-model', '')
  const activeSpeechVoiceId = useLocalStorageManualReset<string>('settings/speech/voice', '')
  const activeSpeechVoice = refManualReset<VoiceInfo | undefined>(undefined)

  // A stored choice means the user has a provider, so the catalogue that describes it is
  // pulled now rather than waiting for a surface to ask. A blank profile pulls nothing.
  if (activeSpeechProvider.value)
    void pullProviderCatalogueIfRegistered()

  const pitch = useLocalStorageManualReset<number>('settings/speech/pitch', 0)
  const rate = useLocalStorageManualReset<number>('settings/speech/rate', 1)
  const ssmlEnabled = useLocalStorageManualReset<boolean>('settings/speech/ssml-enabled', false)
  const isLoadingSpeechProviderVoices = refManualReset<boolean>(false)
  const speechProviderError = refManualReset<string | null>(null)
  const availableVoices = refManualReset<Record<string, VoiceInfo[]>>({})
  const selectedLanguage = useLocalStorageManualReset<string>('settings/speech/language', 'en-US')
  const modelSearchQuery = refManualReset<string>('')

  // Virtual Voice Profiles State
  const savedVoiceProfiles = useLocalStorageManualReset<VoiceProfile[]>('settings/speech/voice-profiles', [])

  // Computed properties
  const availableSpeechProvidersMetadata = computed(() => allAudioSpeechProvidersMetadata.value)

  // Computed properties
  const supportsModelListing = computed(() => {
    return providersStore.getProviderMetadata(activeSpeechProvider.value)?.capabilities.listModels !== undefined
  })

  const providerModels = computed(() => {
    return providersStore.getModelsForProvider(activeSpeechProvider.value)
  })

  const isLoadingActiveProviderModels = computed(() => {
    return providersStore.isLoadingModels[activeSpeechProvider.value] || false
  })

  const activeProviderModelError = computed(() => {
    return providersStore.modelLoadError[activeSpeechProvider.value] || null
  })

  const filteredModels = computed(() => {
    if (!modelSearchQuery.value.trim()) {
      return providerModels.value
    }

    const query = modelSearchQuery.value.toLowerCase().trim()
    return providerModels.value.filter(model =>
      model.name.toLowerCase().includes(query)
      || model.id.toLowerCase().includes(query)
      || (model.description && model.description.toLowerCase().includes(query)),
    )
  })

  const supportsSSML = computed(() => {
    const capability = providersStore.getProviderMetadata(activeSpeechProvider.value)?.capabilities.supportsSSML
    // A vendor whose models differ answers per model; an absent flag reads as unsupported.
    return typeof capability === 'function'
      ? capability(activeSpeechModel.value)
      : capability ?? false
  })

  const supportsPitch = computed(() => {
    const capability = providersStore.getProviderMetadata(activeSpeechProvider.value)?.capabilities.supportsPitch
    return typeof capability === 'function'
      ? capability(activeSpeechModel.value)
      : capability ?? false
  })

  async function loadVoicesForProvider(provider: string) {
    if (!provider) {
      return []
    }

    isLoadingSpeechProviderVoices.value = true
    speechProviderError.value = null

    try {
      const config = providersStore.getProviderConfig(provider)
      const metadata = providersStore.getProviderMetadata(provider)

      // A provider this build does not ship has no metadata to read. A stored draft can
      // still name one, so it has no voices rather than a null dereference.
      if (!metadata) {
        return []
      }

      // Only attempt to fetch voices if the provider is actually configured
      if (metadata.validators?.validateProviderConfig) {
        const validation = await metadata.validators.validateProviderConfig(config)
        if (!validation.valid) {
          console.warn(`[Speech] Skipping voice fetch for unconfigured provider: ${provider}`)
          return []
        }
      }

      const voices = await metadata.capabilities.listVoices?.(config) || []
      // Reassign to trigger reactivity when adding/updating provider entries
      availableVoices.value = {
        ...availableVoices.value,
        [provider]: voices,
      }
      return voices
    }
    catch (error) {
      console.error(`Error fetching voices for ${provider}:`, error)
      speechProviderError.value = errorMessageFrom(error) ?? ('Unknown error')
      return []
    }
    finally {
      isLoadingSpeechProviderVoices.value = false
    }
  }

  // Get voices for a specific provider
  function getVoicesForProvider(provider: string) {
    return availableVoices.value[provider] || []
  }

  // Watch for provider changes and load voices/models
  watch(activeSpeechProvider, async (newProvider, oldProvider) => {
    if (newProvider && oldProvider !== undefined && newProvider !== oldProvider) {
      await Promise.all([
        loadVoicesForProvider(newProvider),
        providersStore.fetchModelsForProvider(newProvider),
      ])
      // Don't reset voice settings when changing providers to allow for persistence
    }
  })

  // Self-healing: Reset active provider if it no longer exists
  const selfHealProvider = () => {
    // Bypass self-healing during onboarding
    if (onboardingStore.needsOnboarding)
      return

    const providerId = activeSpeechProvider.value
    // No choice means nothing to heal.
    if (!providerId)
      return

    const metadataLoaded = Object.keys(providersStore.providerMetadata).length > 0

    // Only reset if metadata is loaded and the provider actually doesn't exist in metadata
    const baseId = providerId.includes(':')
      ? providerId.split(':')[0]
      : providerId
    if (metadataLoaded && !providersStore.providerMetadata[baseId]) {
      activeSpeechProvider.value = ''
      activeSpeechModel.value = ''
      activeSpeechVoiceId.value = ''
      activeSpeechVoice.value = undefined
    }
  }

  watch(activeSpeechProvider, selfHealProvider, { immediate: true })
  watch(() => providersStore.providerMetadata, selfHealProvider, { deep: true })

  // NOTICE: voices are not listed at startup because provider validation can make an
  // HTTP round trip, which the Control Strip does not need until its picker opens.
  // Synthesis does not depend on the list: a missing voice is rebuilt from
  // `activeSpeechVoiceId`. The picker calls `loadVoicesForProvider()` when opened.

  const updateActiveVoice = () => {
    const voiceId = activeSpeechVoiceId.value
    // A vendor that accepts an id it does not list still has a usable voice; the typed
    // id is the whole description there is. A provider whose list is not loaded yet
    // likewise keeps the stored choice usable without forcing a vendor request.
    const acceptsUnlisted = providersStore.getProviderMetadata(activeSpeechProvider.value)?.capabilities.acceptsUnlistedVoiceIds === true
    activeSpeechVoice.value = resolveSpeechVoice(
      activeSpeechProvider.value,
      voiceId,
      availableVoices.value[activeSpeechProvider.value],
      acceptsUnlisted,
    )
  }

  watch(activeSpeechVoiceId, updateActiveVoice, { immediate: true })
  watch(availableVoices, updateActiveVoice, { deep: true })

  /**
   * Transforms text before sending to TTS provider
   */
  function transformTextForSpeech(text: string, providerId: string, voiceProfileId?: string): string {
    // An engine that normalises text itself gets the text as written.
    if (providerProvides(providerId, PROVIDER_SERVICES.ownTextPreprocessing)) {
      return text
    }

    const isVirtual = providerProvides(providerId, PROVIDER_SERVICES.virtualVoiceProfiles) || !!voiceProfileId
    const targetVoiceId = voiceProfileId || activeSpeechVoiceId.value
    const profile = isVirtual
      ? savedVoiceProfiles.value.find(p => p.id === targetVoiceId || p.name === targetVoiceId)
      : null

    if (!profile || !profile.ust.enabled) {
      return text
    }

    // Strip markdown image embeds (e.g., ![caption](url)) so they are not sent to the TTS
    let transformed = text.replace(/!\[.*?\]\(.*?\)/g, '')

    // 1. Resolve bracket action behaviors (supporting fallback/auto-migration of older profiles)
    let asterisks = profile.ust.asterisks
    let squareBrackets = profile.ust.squareBrackets
    let parentheses = profile.ust.parentheses
    let angleBrackets = profile.ust.angleBrackets
    const customBracketEnabled = profile.ust.customBracketEnabled
    const customBracketStart = profile.ust.customBracketStart || ''
    const customBracketEnd = profile.ust.customBracketEnd || ''
    const customBracketAction = profile.ust.customBracketAction || 'ignore'

    if (!asterisks && !squareBrackets && !parentheses && !angleBrackets) {
      const legacyMode = profile.ust.mode || 'mute'
      if (legacyMode === 'mute') {
        asterisks = 'mute'
        squareBrackets = 'mute'
        parentheses = 'mute'
        angleBrackets = 'mute'
      }
      else if (legacyMode === 'flatten') {
        asterisks = 'flatten'
        squareBrackets = 'flatten'
        parentheses = 'flatten'
        angleBrackets = 'flatten'
      }
      else {
        asterisks = 'ignore'
        squareBrackets = 'ignore'
        parentheses = 'ignore'
        angleBrackets = 'ignore'
      }
    }

    // Helper to process a bracket type
    const processBracket = (input: string, start: string, end: string, action: BracketAction): string => {
      if (action === 'ignore' || !start || !end) {
        return input
      }

      const escStart = start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const escEnd = end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

      if (action === 'mute') {
        const regex = new RegExp(`${escStart}.*?${escEnd}`, 'g')
        let result = input.replace(regex, '')
        const boundaryRegex = new RegExp(`[${escStart}${escEnd}]`, 'g')
        result = result.replace(boundaryRegex, '')
        return result
      }
      else if (action === 'flatten') {
        const boundaryRegex = new RegExp(`[${escStart}${escEnd}]`, 'g')
        return input.replace(boundaryRegex, '')
      }
      else if (action === 'token') {
        const regex = new RegExp(`${escStart}(.*?)${escEnd}`, 'g')
        return input.replace(regex, '<|$1|>')
      }

      return input
    }

    // 2. Process bracket modes
    transformed = processBracket(transformed, '*', '*', asterisks)
    transformed = processBracket(transformed, '[', ']', squareBrackets)
    transformed = processBracket(transformed, '(', ')', parentheses)
    transformed = processBracket(transformed, '<', '>', angleBrackets)

    // Process custom bracket if enabled
    if (customBracketEnabled) {
      transformed = processBracket(transformed, customBracketStart, customBracketEnd, customBracketAction)
    }

    // Legacy custom strip character fallback (if profile has customStripChars and was in custom mode)
    if (profile.ust.mode === 'custom' && profile.ust.customStripChars) {
      const escapedChars = profile.ust.customStripChars.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (escapedChars) {
        const regex = new RegExp(`[${escapedChars}]`, 'g')
        transformed = transformed.replace(regex, '')
      }
    }

    // 3. Strip Emojis
    if (profile.ust.stripEmojis) {
      transformed = transformed.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
      transformed = transformed.replace(/\u200D/g, '')
    }

    // 4. Strip Symbols & Kaomoji (Extreme Cleaning)
    if (profile.ust.stripSymbols) {
      transformed = transformed.replace(/[^\p{L}\p{N}\s.,!?;:"'-]/gu, '')
    }

    // 5. Tilde substitution
    if (profile.ust.tildeReplacement !== undefined) {
      const replacement = profile.ust.tildeReplacement.trim()
      if (replacement) {
        transformed = transformed.replace(/~/g, ` ${replacement} `)
      }
      else {
        transformed = transformed.replace(/~/g, '')
      }
    }

    // 6. Custom Replacement Rules
    if (profile.ust.customReplacements && Array.isArray(profile.ust.customReplacements)) {
      for (const rule of profile.ust.customReplacements) {
        if (!rule.pattern)
          continue
        try {
          if (rule.type === 'regex') {
            let pattern = rule.pattern
            let flags = ''
            if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
              const lastSlash = pattern.lastIndexOf('/')
              flags = pattern.slice(lastSlash + 1)
              pattern = pattern.slice(1, lastSlash)
            }
            const regex = new RegExp(pattern, flags)
            transformed = transformed.replace(regex, rule.replacement)
          }
          else {
            const escPattern = rule.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            const flags = rule.caseSensitive ? 'g' : 'gi'
            const regexStr = rule.wholeWord
              ? `\\b${escPattern}\\b`
              : escPattern
            const regex = new RegExp(regexStr, flags)
            transformed = transformed.replace(regex, rule.replacement)
          }
        }
        catch (err) {
          console.error('Failed to apply custom replacement rule:', rule, err)
        }
      }
    }

    return transformed.replace(/\s+/g, ' ').trim()
  }

  /**
   * Generate speech using the specified provider and settings
   *
   * @param provider The speech provider instance
   * @param model The model to use
   * @param input The text input to convert to speech
   * @param voice The voice ID to use
   * @param providerConfig Additional provider configuration
   * @returns ArrayBuffer containing the audio data
   */
  async function speech(
    provider: SpeechProviderWithExtraOptions<string, unknown>,
    model: string,
    input: string,
    voice: string,
    providerConfig: Record<string, unknown> = {},
  ): Promise<ArrayBuffer> {
    const profile = savedVoiceProfiles.value.find(p => p.id === voice || p.name === voice)

    let targetProvider = provider
    let targetModel = model
    let targetVoice = voice
    let targetConfig = providerConfig
    let transformedInput = input

    if (profile) {
      const rawProvider = await providersStore.getProviderInstance<SpeechProviderWithExtraOptions<string, unknown>>(profile.baseProvider)
      if (rawProvider) {
        targetProvider = rawProvider
        targetModel = profile.baseModel || (providersStore.getProviderConfig(profile.baseProvider)?.model as string) || ''
        targetVoice = profile.baseVoice
        targetConfig = profile.effects
        transformedInput = transformTextForSpeech(input, profile.baseProvider, profile.id)
      }
      else {
        transformedInput = transformTextForSpeech(input, activeSpeechProvider.value)
      }
    }
    else {
      // A virtual or silent provider synthesises nothing, so the text goes through the
      // provider the user chose. Nothing is picked on their behalf: an unconfigured
      // speech faculty is reported instead.
      const activeProviderId = activeSpeechProvider.value
      if (model === 'virtual' || providerProvides(activeProviderId, PROVIDER_SERVICES.virtualVoiceProfiles)) {
        if (!activeProviderId
          || providerProvides(activeProviderId, PROVIDER_SERVICES.virtualVoiceProfiles)
          || providerProvides(activeProviderId, PROVIDER_SERVICES.silentSpeech)) {
          throw new ProviderNotConfiguredError('speech')
        }
        const rawFallback = await providersStore.getProviderInstance<SpeechProviderWithExtraOptions<string, unknown>>(activeProviderId)
        if (rawFallback) {
          targetProvider = rawFallback
          targetModel = activeSpeechModel.value || (providersStore.getProviderConfig(activeProviderId)?.model as string) || ''
        }
      }
      transformedInput = transformTextForSpeech(input, activeProviderId)
    }

    // Bail if transformer emptied the text
    if (!transformedInput.trim()) {
      return new ArrayBuffer(0)
    }

    const response = await generateSpeech({
      ...targetProvider.speech(targetModel, {
        ...targetConfig,
      }),
      input: transformedInput,
      voice: targetVoice,
    })

    const proactivityStore = useProactivityStore()
    proactivityStore.incrementMetric('tts')

    return response
  }

  function generateSSML(
    text: string,
    voice: VoiceInfo,
    providerConfig?: Record<string, unknown>,
  ): string {
    const pitch = typeof providerConfig?.pitch === 'number' ? providerConfig.pitch : undefined
    const speed = typeof providerConfig?.speed === 'number' ? providerConfig.speed : undefined
    const volume = typeof providerConfig?.volume === 'number' ? providerConfig.volume : undefined

    const prosody = {
      pitch: pitch != null
        ? toSignedPercent(pitch)
        : undefined,
      rate: speed != null
        ? speed !== 1.0
          ? `${speed}`
          : '1'
        : undefined,
      volume: volume != null
        ? toSignedPercent(volume)
        : undefined,
    }

    const hasProsody = Object.values(prosody).some(value => value != null)

    const ssmlXast = x('speak', { 'version': '1.0', 'xmlns': 'http://www.w3.org/2001/10/synthesis', 'xml:lang': voice.languages[0]?.code || 'en-US' }, [
      x('voice', { name: voice.id, gender: voice.gender || 'neutral' }, [
        hasProsody
          ? x('prosody', {
              pitch: prosody.pitch,
              rate: prosody.rate,
              volume: prosody.volume,
            }, [
              text,
            ])
          : text,
      ]),
    ])

    return toXml(ssmlXast)
  }

  const configured = computed(() => {
    const providerId = activeSpeechProvider.value
    // No choice, or a provider that answers with silence, means there is nothing to speak.
    if (!providerId || providerProvides(providerId, PROVIDER_SERVICES.silentSpeech))
      return false

    let hasModel = !!activeSpeechModel.value
    let hasVoice = !!activeSpeechVoiceId.value

    // A vendor that accepts an unlisted voice id may hold the model and voice in its own
    // configured options instead of the picker.
    if (providersStore.getProviderMetadata(providerId)?.capabilities.acceptsUnlistedVoiceIds) {
      const providerConfig = providersStore.getProviderConfig(providerId)
      hasModel ||= !!providerConfig?.model
      hasVoice ||= !!providerConfig?.voice
    }

    return hasModel && hasVoice
  })

  function resetState() {
    activeSpeechProvider.reset()
    activeSpeechModel.reset()
    activeSpeechVoiceId.reset()
    activeSpeechVoice.reset()
    pitch.reset()
    rate.reset()
    savedVoiceProfiles.reset()
    ssmlEnabled.reset()
    selectedLanguage.reset()
    modelSearchQuery.reset()

    availableVoices.reset()
    speechProviderError.reset()
    isLoadingSpeechProviderVoices.reset()
  }

  function saveVoiceProfile(profile: VoiceProfile) {
    const index = savedVoiceProfiles.value.findIndex(p => p.id === profile.id)
    if (index !== -1) {
      savedVoiceProfiles.value[index] = profile
    }
    else {
      savedVoiceProfiles.value.push(profile)
    }
    if (providerProvides(activeSpeechProvider.value, PROVIDER_SERVICES.virtualVoiceProfiles)) {
      void loadVoicesForProvider(activeSpeechProvider.value)
    }
  }

  function deleteVoiceProfile(id: string) {
    savedVoiceProfiles.value = savedVoiceProfiles.value.filter(p => p.id !== id)
    if (activeSpeechVoiceId.value === id) {
      activeSpeechVoiceId.value = ''
      activeSpeechVoice.value = undefined
    }
    if (providerProvides(activeSpeechProvider.value, PROVIDER_SERVICES.virtualVoiceProfiles)) {
      void loadVoicesForProvider(activeSpeechProvider.value)
    }
  }

  return {
    // State
    configured,
    activeSpeechProvider,
    activeSpeechModel,
    activeSpeechVoice,
    activeSpeechVoiceId,
    pitch,
    rate,
    ssmlEnabled,
    selectedLanguage,
    isLoadingSpeechProviderVoices,
    speechProviderError,
    availableVoices,
    modelSearchQuery,

    savedVoiceProfiles,

    // Computed
    availableSpeechProvidersMetadata,
    supportsSSML,
    supportsPitch,
    supportsModelListing,
    providerModels,
    isLoadingActiveProviderModels,
    activeProviderModelError,
    filteredModels,

    // Actions
    speech,
    loadVoicesForProvider,
    getVoicesForProvider,
    generateSSML,
    transformTextForSpeech,
    saveVoiceProfile,
    deleteVoiceProfile,
    resetState,
  }
})
