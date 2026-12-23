/**
 * Per-faculty provider bindings and failover policy.
 *
 * - a binding starts blank: this store never picks a provider, and `requireFaculty` is how
 *   a caller reports the gap instead of guessing
 * - a fallback is the user's own choice (`setFallback`); nothing derives one
 * - the policy half (failover triggers, notification style, recovery interval) has a factory default
 * - a legacy key migrates only when the provider it names is still shipped
 */

import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { getProviderDefinition } from './providers/catalog'
import { ProviderNotConfiguredError } from './providers/selection'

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

/** A binding for one faculty: `provider: ''` means the user has not chosen one. */
export interface FacultyBinding {
  provider: string
  model: string
  voiceId?: string
  isFallback: boolean
}

const FACULTIES = [
  'consciousness',
  'speech',
  'hearing',
  'artistry',
  'vision',
] as const satisfies ReadonlyArray<FacultyName>

/** Per-faculty failover policy. Nothing here names a provider. */
const FACULTY_POLICY: Record<FacultyName, Pick<FacultyConfig, 'autoFailover' | 'failoverTriggers' | 'notificationStyle' | 'recoveryIntervalMinutes'>> = {
  consciousness: {
    autoFailover: true,
    failoverTriggers: [
      'auth',
      'quota',
      'server_error',
      'timeout',
    ],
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

/** A faculty with no choice made: blank binding, factory policy. */
function blankFaculty(faculty: FacultyName): FacultyConfig {
  return {
    primaryProvider: '',
    primaryModel: '',
    fallbackProvider: '',
    fallbackModel: '',
    ...FACULTY_POLICY[faculty],
  }
}

/** Factory state per faculty: the policy, with no provider and no fallback chosen. */
export function factorySafeDefaults(): GlobalFacultyDefaultsState {
  return {
    consciousness: blankFaculty('consciousness'),
    speech: blankFaculty('speech'),
    hearing: blankFaculty('hearing'),
    artistry: blankFaculty('artistry'),
    vision: blankFaculty('vision'),
  }
}

/** A stored value as a plain id: the vision keys were written bare, the rest JSON-quoted. */
function unquote(raw: string | null): string {
  return raw?.replace(/^"|"$/g, '') ?? ''
}

/** The id a legacy key names, or `''` when blank or no longer shipped by this build. */
function migratedProvider(raw: string | null): string {
  const id = unquote(raw)
  return id && getProviderDefinition(id)
    ? id
    : ''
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
        consciousness: {
          ...base.consciousness,
          ...parsed.consciousness,
        },
        speech: {
          ...base.speech,
          ...parsed.speech,
        },
        hearing: {
          ...base.hearing,
          ...parsed.hearing,
        },
        artistry: {
          ...base.artistry,
          ...parsed.artistry,
        },
        vision: {
          ...base.vision,
          ...parsed.vision,
        },
      }
    }

    // Legacy per-faculty keys. A value migrates only when this build still ships the
    // provider it names: a dead id would read as configured and fail on first use.
    const consciousnessProvider = migratedProvider(window.localStorage.getItem('settings/consciousness/active-provider'))
    if (consciousnessProvider) {
      base.consciousness.primaryProvider = consciousnessProvider
      base.consciousness.primaryModel = unquote(window.localStorage.getItem('settings/consciousness/active-model'))
    }

    const speechProvider = migratedProvider(window.localStorage.getItem('settings/speech/active-provider'))
    if (speechProvider) {
      base.speech.primaryProvider = speechProvider
      base.speech.primaryModel = unquote(window.localStorage.getItem('settings/speech/active-model'))
      const voice = unquote(window.localStorage.getItem('settings/speech/voice'))
      if (voice)
        base.speech.primaryVoiceId = voice
    }

    const hearingProvider = migratedProvider(window.localStorage.getItem('settings/hearing/active-provider'))
    if (hearingProvider) {
      base.hearing.primaryProvider = hearingProvider
      base.hearing.primaryModel = unquote(window.localStorage.getItem('settings/hearing/active-model'))
    }

    const artistryProvider = migratedProvider(window.localStorage.getItem('artistry-provider'))
    if (artistryProvider) {
      base.artistry.primaryProvider = artistryProvider
      base.artistry.primaryModel = unquote(window.localStorage.getItem('artistry-model'))
    }

    const visionProvider = migratedProvider(window.localStorage.getItem('settings/vision/active-provider'))
    if (visionProvider) {
      base.vision.primaryProvider = visionProvider
      base.vision.primaryModel = unquote(window.localStorage.getItem('settings/vision/active-model'))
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
        ...(voiceId !== undefined
          ? { primaryVoiceId: voiceId }
          : {}),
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
        ...(voiceId !== undefined
          ? { fallbackVoiceId: voiceId }
          : {}),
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
        ...(triggers
          ? { failoverTriggers: triggers }
          : {}),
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

  /**
   * The binding the user configured, or blank. A card override wins over the stored
   * binding; nothing is guessed, so a faculty the user has not chosen answers
   * `provider: ''`.
   */
  function resolveFaculty(
    faculty: FacultyName,
    cardOverride?: { provider?: string, model?: string, voiceId?: string },
  ): FacultyBinding {
    const cardProvider = cardOverride?.provider?.trim()

    if (cardProvider && cardProvider !== 'inherit' && cardProvider !== 'default') {
      return {
        provider: cardProvider,
        model: cardOverride?.model?.trim() || '',
        voiceId: cardOverride?.voiceId?.trim(),
        isFallback: false,
      }
    }

    const stored = defaults.value[faculty]
    return {
      provider: stored?.primaryProvider ?? '',
      model: stored?.primaryModel ?? '',
      voiceId: stored?.primaryVoiceId,
      isFallback: false,
    }
  }

  /**
   * The binding a call needs to run. Rejects with {@link ProviderNotConfiguredError} when
   * the user has not chosen one, so the caller reports the gap instead of picking a
   * provider on the user's behalf.
   */
  function requireFaculty(
    faculty: FacultyName,
    cardOverride?: { provider?: string, model?: string, voiceId?: string },
  ): FacultyBinding {
    const resolved = resolveFaculty(faculty, cardOverride)
    if (!resolved.provider)
      throw new ProviderNotConfiguredError(faculty)
    return resolved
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
    requireFaculty,
  }
})
