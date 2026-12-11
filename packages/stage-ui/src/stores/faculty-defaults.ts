import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { getProviderDefinition, listProviderDefinitions } from './providers/catalog'

export type FacultyName = 'consciousness' | 'speech' | 'hearing' | 'artistry' | 'vision'

export type FailoverTrigger = 'auth' | 'quota' | 'server_error' | 'timeout'

export interface FacultyConfig {
  primaryProvider: string
  primaryModel: string
  primaryVoiceId?: string
  fallbackProvider: string
  fallbackModel: string
  fallbackVoiceId?: string
  autoFailover: boolean
  failoverTriggers: FailoverTrigger[]
  notificationStyle: 'toast' | 'badge' | 'silent'
  recoveryIntervalMinutes: number
}

export interface GlobalFacultyDefaultsState {
  consciousness: FacultyConfig
  speech: FacultyConfig
  hearing: FacultyConfig
  artistry: FacultyConfig
  vision: FacultyConfig
}

const FACULTIES = ['consciousness', 'speech', 'hearing', 'artistry', 'vision'] as const satisfies ReadonlyArray<FacultyName>

/** Per-faculty failover policy. Provider and model come from `ProviderDefinition.defaults`. */
const FACULTY_POLICY: Record<FacultyName, Pick<FacultyConfig, 'autoFailover' | 'failoverTriggers' | 'notificationStyle' | 'recoveryIntervalMinutes'>> = {
  consciousness: {
    autoFailover: true,
    failoverTriggers: ['auth', 'quota', 'server_error', 'timeout'],
    notificationStyle: 'toast',
    recoveryIntervalMinutes: 15,
  },
  speech: {
    autoFailover: true,
    failoverTriggers: ['server_error', 'timeout'],
    notificationStyle: 'toast',
    recoveryIntervalMinutes: 0,
  },
  hearing: {
    autoFailover: true,
    failoverTriggers: ['server_error', 'timeout'],
    notificationStyle: 'toast',
    recoveryIntervalMinutes: 0,
  },
  artistry: {
    autoFailover: true,
    failoverTriggers: ['server_error', 'timeout'],
    notificationStyle: 'toast',
    recoveryIntervalMinutes: 15,
  },
  vision: {
    autoFailover: false,
    failoverTriggers: [],
    notificationStyle: 'toast',
    recoveryIntervalMinutes: 0,
  },
}

/** The lowest-`order` provider declaring `role` for `faculty`, or `''`. */
function declaredProvider(faculty: FacultyName, role: 'primaryFor' | 'fallbackFor'): string {
  const declared = listProviderDefinitions()
    .filter(definition => definition.defaults?.[role]?.includes(faculty) ?? false)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return declared[0]?.id ?? ''
}

/**
 * Model and voice from `defaults`, else from the form field defaults (which may be
 * device-dependent, e.g. Kokoro's quantization).
 */
function providerConfig(providerId: string): { model: string, voice?: string } {
  const definition = getProviderDefinition(providerId)
  if (!definition)
    return { model: '' }
  const fromFields = defaultsFromFields(definition.fields)
  return {
    model: definition.defaults?.model ?? String(fromFields.model ?? ''),
    voice: definition.defaults?.voice,
  }
}

function facultyConfig(faculty: FacultyName): FacultyConfig {
  const primaryProvider = declaredProvider(faculty, 'primaryFor')
  const fallbackProvider = declaredProvider(faculty, 'fallbackFor')
  const primary = providerConfig(primaryProvider)
  const fallback = providerConfig(fallbackProvider)

  return {
    primaryProvider,
    primaryModel: primary.model,
    ...(primary.voice !== undefined ? { primaryVoiceId: primary.voice } : {}),
    fallbackProvider,
    fallbackModel: fallback.model,
    ...(fallback.voice !== undefined ? { fallbackVoiceId: fallback.voice } : {}),
    ...FACULTY_POLICY[faculty],
  }
}

/** Factory config per faculty, read from the catalogue at call time. */
export function factorySafeDefaults(): GlobalFacultyDefaultsState {
  return {
    consciousness: facultyConfig('consciousness'),
    speech: facultyConfig('speech'),
    hearing: facultyConfig('hearing'),
    artistry: facultyConfig('artistry'),
    vision: facultyConfig('vision'),
  }
}

function getInitialStateWithMigration(): GlobalFacultyDefaultsState {
  const base = factorySafeDefaults()

  if (typeof window === 'undefined')
    return base

  try {
    const existing = window.localStorage.getItem('settings/faculties/defaults')
    if (existing) {
      const parsed = JSON.parse(existing)
      return {
        consciousness: { ...base.consciousness, ...parsed.consciousness },
        speech: { ...base.speech, ...parsed.speech },
        hearing: { ...base.hearing, ...parsed.hearing },
        artistry: { ...base.artistry, ...parsed.artistry },
        vision: { ...base.vision, ...parsed.vision },
      }
    }

    // Migrate from legacy individual localStorage keys if present
    const legacyConsciousnessProvider = window.localStorage.getItem('settings/consciousness/active-provider')
    const legacyConsciousnessModel = window.localStorage.getItem('settings/consciousness/active-model')
    if (legacyConsciousnessProvider && legacyConsciousnessProvider !== '""') {
      base.consciousness.primaryProvider = legacyConsciousnessProvider.replace(/^"|"$/g, '')
      if (legacyConsciousnessModel)
        base.consciousness.primaryModel = legacyConsciousnessModel.replace(/^"|"$/g, '')
    }

    const legacySpeechProvider = window.localStorage.getItem('settings/speech/active-provider')
    const legacySpeechModel = window.localStorage.getItem('settings/speech/active-model')
    const legacySpeechVoice = window.localStorage.getItem('settings/speech/voice')
    if (legacySpeechProvider && legacySpeechProvider !== '""' && !legacySpeechProvider.includes('speech-noop')) {
      base.speech.primaryProvider = legacySpeechProvider.replace(/^"|"$/g, '')
      if (legacySpeechModel)
        base.speech.primaryModel = legacySpeechModel.replace(/^"|"$/g, '')
      if (legacySpeechVoice && legacySpeechVoice !== '""')
        base.speech.primaryVoiceId = legacySpeechVoice.replace(/^"|"$/g, '')
    }

    const legacyHearingProvider = window.localStorage.getItem('settings/hearing/active-provider')
    const legacyHearingModel = window.localStorage.getItem('settings/hearing/active-model')
    if (legacyHearingProvider && legacyHearingProvider !== '""') {
      base.hearing.primaryProvider = legacyHearingProvider.replace(/^"|"$/g, '')
      if (legacyHearingModel)
        base.hearing.primaryModel = legacyHearingModel.replace(/^"|"$/g, '')
    }

    const legacyArtistryProvider = window.localStorage.getItem('artistry-provider')
    const legacyArtistryModel = window.localStorage.getItem('artistry-model')
    if (legacyArtistryProvider && legacyArtistryProvider !== '""' && !legacyArtistryProvider.includes('comfyui')) {
      base.artistry.primaryProvider = legacyArtistryProvider.replace(/^"|"$/g, '')
      if (legacyArtistryModel)
        base.artistry.primaryModel = legacyArtistryModel.replace(/^"|"$/g, '')
    }

    const legacyVisionProvider = window.localStorage.getItem('settings/vision/active-provider')
    const legacyVisionModel = window.localStorage.getItem('settings/vision/active-model')
    if (legacyVisionProvider && legacyVisionProvider !== '""') {
      base.vision.primaryProvider = legacyVisionProvider.replace(/^"|"$/g, '')
      if (legacyVisionModel)
        base.vision.primaryModel = legacyVisionModel.replace(/^"|"$/g, '')
    }
  }
  catch (e) {
    console.warn('[FacultyDefaults] Failed to migrate legacy faculty settings:', e)
  }

  return base
}

export const useFacultyDefaultsStore = defineStore('faculty-defaults', () => {
  const defaults = useLocalStorageManualReset<GlobalFacultyDefaultsState>(
    'settings/faculties/defaults',
    getInitialStateWithMigration(),
  )

  const consciousness = computed(() => defaults.value.consciousness)
  const speech = computed(() => defaults.value.speech)
  const hearing = computed(() => defaults.value.hearing)
  const artistry = computed(() => defaults.value.artistry)
  const vision = computed(() => defaults.value.vision)

  const isGlobalCircuitBreakerEnabled = computed(() => {
    return defaults.value.consciousness.autoFailover
      || defaults.value.speech.autoFailover
      || defaults.value.hearing.autoFailover
      || defaults.value.artistry.autoFailover
  })

  function syncLegacyKeys(faculty: FacultyName, provider: string, model: string, voiceId?: string) {
    if (typeof window === 'undefined')
      return

    try {
      if (faculty === 'consciousness') {
        window.localStorage.setItem('settings/consciousness/active-provider', JSON.stringify(provider))
        window.localStorage.setItem('settings/consciousness/active-model', JSON.stringify(model))
      }
      else if (faculty === 'speech') {
        window.localStorage.setItem('settings/speech/active-provider', JSON.stringify(provider))
        window.localStorage.setItem('settings/speech/active-model', JSON.stringify(model))
        if (voiceId)
          window.localStorage.setItem('settings/speech/voice', JSON.stringify(voiceId))
      }
      else if (faculty === 'hearing') {
        window.localStorage.setItem('settings/hearing/active-provider', JSON.stringify(provider))
        window.localStorage.setItem('settings/hearing/active-model', JSON.stringify(model))
      }
      else if (faculty === 'artistry') {
        window.localStorage.setItem('artistry-provider', JSON.stringify(provider))
        window.localStorage.setItem('artistry-model', JSON.stringify(model))
      }
      else if (faculty === 'vision') {
        window.localStorage.setItem('settings/vision/active-provider', provider)
        window.localStorage.setItem('settings/vision/active-model', model)
      }
    }
    catch {}
  }

  function setPrimary(faculty: FacultyName, provider: string, model: string, voiceId?: string) {
    if (!defaults.value[faculty])
      return

    defaults.value = {
      ...defaults.value,
      [faculty]: {
        ...defaults.value[faculty],
        primaryProvider: provider,
        primaryModel: model,
        ...(voiceId !== undefined ? { primaryVoiceId: voiceId } : {}),
      },
    }
    syncLegacyKeys(faculty, provider, model, voiceId)
  }

  function setFallback(faculty: FacultyName, provider: string, model: string, voiceId?: string) {
    if (!defaults.value[faculty])
      return

    defaults.value = {
      ...defaults.value,
      [faculty]: {
        ...defaults.value[faculty],
        fallbackProvider: provider,
        fallbackModel: model,
        ...(voiceId !== undefined ? { fallbackVoiceId: voiceId } : {}),
      },
    }
  }

  function setCircuitBreaker(
    faculty: FacultyName,
    autoFailover: boolean,
    triggers?: FailoverTrigger[],
  ) {
    if (!defaults.value[faculty])
      return

    defaults.value = {
      ...defaults.value,
      [faculty]: {
        ...defaults.value[faculty],
        autoFailover,
        ...(triggers ? { failoverTriggers: triggers } : {}),
      },
    }
  }

  function setNotificationStyle(faculty: FacultyName, style: 'toast' | 'badge' | 'silent') {
    if (!defaults.value[faculty])
      return

    defaults.value = {
      ...defaults.value,
      [faculty]: {
        ...defaults.value[faculty],
        notificationStyle: style,
      },
    }
  }

  function setRecoveryInterval(faculty: FacultyName, minutes: number) {
    if (!defaults.value[faculty])
      return

    defaults.value = {
      ...defaults.value,
      [faculty]: {
        ...defaults.value[faculty],
        recoveryIntervalMinutes: minutes,
      },
    }
  }

  function resetToFactorySafe() {
    const factory = factorySafeDefaults()
    defaults.value = factory
    for (const faculty of FACULTIES) {
      syncLegacyKeys(
        faculty,
        factory[faculty].primaryProvider,
        factory[faculty].primaryModel,
      )
    }
  }

  function resetFaculty(faculty: FacultyName) {
    const factory = factorySafeDefaults()[faculty]
    if (!factory)
      return

    defaults.value = {
      ...defaults.value,
      [faculty]: factory,
    }
    syncLegacyKeys(
      faculty,
      factory.primaryProvider,
      factory.primaryModel,
    )
  }

  function resolveFaculty(
    faculty: FacultyName,
    cardOverride?: { provider?: string, model?: string, voiceId?: string },
  ): { provider: string, model: string, voiceId?: string, isFallback: boolean } {
    const cardProvider = cardOverride?.provider?.trim()
    const cardModel = cardOverride?.model?.trim()
    const cardVoiceId = cardOverride?.voiceId?.trim()

    if (cardProvider && cardProvider !== 'inherit' && cardProvider !== 'default') {
      return {
        provider: cardProvider,
        model: cardModel || '',
        voiceId: cardVoiceId,
        isFallback: false,
      }
    }

    // Stored config first; the catalogue when the store has not been seeded yet or
    // names a provider this build no longer ships.
    const stored = defaults.value[faculty]
    if (stored?.primaryProvider && getProviderDefinition(stored.primaryProvider)) {
      return {
        provider: stored.primaryProvider,
        model: stored.primaryModel,
        voiceId: stored.primaryVoiceId,
        isFallback: false,
      }
    }

    const factory = factorySafeDefaults()[faculty]
    return {
      provider: factory.primaryProvider,
      model: factory.primaryModel,
      voiceId: factory.primaryVoiceId,
      isFallback: false,
    }
  }

  return {
    defaults,
    consciousness,
    speech,
    hearing,
    artistry,
    vision,
    isGlobalCircuitBreakerEnabled,
    setPrimary,
    setFallback,
    setCircuitBreaker,
    setNotificationStyle,
    setRecoveryInterval,
    resetToFactorySafe,
    resetFaculty,
    resolveFaculty,
  }
})
