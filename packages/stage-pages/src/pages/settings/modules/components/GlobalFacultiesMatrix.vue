<script setup lang="ts">
import type { ArtistryModelOption } from '@proj-airi/stage-shared'
import type { FacultyName, FailoverTrigger } from '@proj-airi/stage-ui/stores'

import { getArtistryDriver, listArtistryDrivers } from '@proj-airi/stage-ui/libs/artistry/catalog'
import { useFacultyDefaultsStore } from '@proj-airi/stage-ui/stores'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useArtistryProviderSettingsStore } from '@proj-airi/stage-ui/stores/modules/artistry-provider-settings'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { getProviderDefinition, listProviderDefinitions } from '@proj-airi/stage-ui/stores/providers/catalog'
import { useSettingsUserProfile } from '@proj-airi/stage-ui/stores/settings/user-profile'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { toast } from 'vue-sonner'

const facultyDefaultsStore = useFacultyDefaultsStore()
const providersStore = useProvidersStore()
const airiCardStore = useAiriCardStore()
const artistrySettingsStore = useArtistryProviderSettingsStore()
const speechStore = useSpeechStore()
const userProfileStore = useSettingsUserProfile()

const {
  defaults,
  consciousness,
  speech,
  hearing,
  artistry,
  vision,
  isGlobalCircuitBreakerEnabled,
} = storeToRefs(facultyDefaultsStore)

const { activeCard } = storeToRefs(airiCardStore)

const {
  allChatProvidersMetadata,
  allAudioSpeechProvidersMetadata,
  allAudioTranscriptionProvidersMetadata,
  allVisionProvidersMetadata,
} = storeToRefs(providersStore)

/**
 * Model lists a driver fetched for itself, keyed by provider id.
 *
 * The matrix offers the driver's own catalogue: what it ships with until it answers, then
 * whatever it last listed. Nothing is cached across providers.
 */
const remoteArtistryModels = ref<Record<string, ArtistryModelOption[]>>({})

async function refreshArtistryModels(providerId: string) {
  const driver = getArtistryDriver(providerId)
  if (!driver?.listModels)
    return
  try {
    remoteArtistryModels.value = {
      ...remoteArtistryModels.value,
      [providerId]: await driver.listModels(artistrySettingsStore.get(providerId)),
    }
  }
  catch (error) {
    // A catalogue that cannot be read leaves the declared list in place; nothing is invented.
    console.warn(`[Artistry] Could not read ${driver.name}'s model list:`, error)
  }
}

const activeDrawerFaculty = ref<FacultyName | null>(null)
const tempPrimaryProvider = ref('')
const tempPrimaryModel = ref('')
// Blank by design: the drawer opens on whatever the user stored, which may be nothing.
const tempPrimaryVoiceId = ref('')
const tempFallbackProvider = ref('')
const tempFallbackModel = ref('')
const tempFallbackVoiceId = ref('')
const tempAutoFailover = ref(true)
const tempTriggers = ref<FailoverTrigger[]>([])
const tempNotificationStyle = ref<'toast' | 'badge' | 'silent'>('toast')
const tempRecoveryInterval = ref(15)

const showSimulatedToast = ref(false)

const activeCharacterName = computed(() => activeCard.value?.name || 'Active Companion')

// Compute active card override text for the current drawer faculty
const activeCardOverrideText = computed(() => {
  if (!activeDrawerFaculty.value || !activeCard.value)
    return 'None (Inheriting Global Preferred)'

  const ext = activeCard.value.extensions?.airi
  if (!ext)
    return 'None (Inheriting Global Preferred)'

  if (activeDrawerFaculty.value === 'consciousness') {
    const p = ext.modules?.consciousness?.provider
    const m = ext.modules?.consciousness?.model
    return (p && p !== 'inherit' && p !== 'default')
      ? `${p} / ${m || 'default'}`
      : 'None (Inheriting Global Preferred)'
  }
  if (activeDrawerFaculty.value === 'speech') {
    const v = ext.modules?.speech?.voice_id || ext.modules?.speech?.model
    const p = ext.modules?.speech?.provider
    return (p && p !== 'inherit' && p !== 'default')
      ? `${p} / ${v || 'default'}`
      : 'None (Inheriting Global Preferred)'
  }
  if (activeDrawerFaculty.value === 'artistry') {
    const p = ext.artistry?.provider
    const m = ext.artistry?.model
    return p
      ? `${p} / ${m || 'default'}`
      : 'None (Inheriting Global Preferred)'
  }
  return 'System Hardware / Client Sensor'
})

const facultyPlaygroundRoute = computed(() => {
  if (!activeDrawerFaculty.value)
    return '/settings/modules'
  return `/settings/modules/${activeDrawerFaculty.value}`
})

interface FacultyMeta {
  id: FacultyName
  name: string
  icon: string
  badgeColor: string
  primaryLabel: string
  fallbackLabel: string
}

function formatEngineLabel(provider: string, model: string, voiceId?: string): string {
  if (!provider)
    return 'Unset'
  // The provider's own name is the label; the chosen voice or model is the qualifier.
  const metadata = providersStore.getProviderMetadata(provider)
  const name = metadata?.localizedName || metadata?.name || provider
  if (voiceId)
    return `${name} (${voiceId})`
  if (model) {
    const shortModel = model.includes('/')
      ? model.split('/').pop()
      : model
    return `${name} (${shortModel})`
  }
  return name
}

const facultiesList = computed<FacultyMeta[]>(() => [
  {
    id: 'consciousness',
    name: 'Mind (LLM)',
    icon: '🧠',
    badgeColor: 'text-purple-400 bg-purple-500/10 border-purple-500/20',
    primaryLabel: formatEngineLabel(consciousness.value.primaryProvider, consciousness.value.primaryModel),
    fallbackLabel: formatEngineLabel(consciousness.value.fallbackProvider, consciousness.value.fallbackModel),
  },
  {
    id: 'speech',
    name: 'Speech (TTS)',
    icon: '🗣️',
    badgeColor: 'text-blue-400 bg-blue-500/10 border-blue-500/20',
    primaryLabel: formatEngineLabel(speech.value.primaryProvider, speech.value.primaryModel, speech.value.primaryVoiceId),
    fallbackLabel: formatEngineLabel(speech.value.fallbackProvider, speech.value.fallbackModel, speech.value.fallbackVoiceId),
  },
  {
    id: 'hearing',
    name: 'Hearing (STT)',
    icon: '👂',
    badgeColor: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
    primaryLabel: formatEngineLabel(hearing.value.primaryProvider, hearing.value.primaryModel),
    fallbackLabel: formatEngineLabel(hearing.value.fallbackProvider, hearing.value.fallbackModel),
  },
  {
    id: 'artistry',
    name: 'Artistry (Studio)',
    icon: '🎨',
    badgeColor: 'text-pink-400 bg-pink-500/10 border-pink-500/20',
    primaryLabel: formatEngineLabel(artistry.value.primaryProvider, artistry.value.primaryModel),
    fallbackLabel: formatEngineLabel(artistry.value.fallbackProvider, artistry.value.fallbackModel),
  },
  {
    id: 'vision',
    name: 'Vision (VLM / Tags)',
    icon: '👁️',
    badgeColor: 'text-amber-400 bg-amber-500/10 border-amber-500/20',
    primaryLabel: formatEngineLabel(vision.value.primaryProvider, vision.value.primaryModel),
    fallbackLabel: formatEngineLabel(vision.value.fallbackProvider, vision.value.fallbackModel),
  },
])

// Provider definitions per faculty
interface ProviderItem {
  id: string
  name: string
  isRecommended?: boolean
}

const allFacultyProviders = computed<ProviderItem[]>(() => {
  if (!activeDrawerFaculty.value)
    return []

  // Artistry providers come from two self-describing registries: catalogue entries declared
  // for image generation, and the driver modules this build ships. Neither is listed here.
  if (activeDrawerFaculty.value === 'artistry') {
    const declared = listProviderDefinitions()
      .filter(definition => definition.tasks?.includes('image-generation'))
      .map(definition => ({
        id: definition.id,
        name: definition.name,
        isRecommended: definition.business?.({
          t: ((key: string) => key) as never,
        }).beginnerRecommended === true,
      }))
    const drivers = listArtistryDrivers()
      .filter(driver => !declared.some(entry => entry.id === driver.id))
      .map(driver => ({ id: driver.id, name: driver.name, isRecommended: false }))
    return [
      ...declared,
      ...drivers,
      { id: 'none', name: 'None (Disabled)', isRecommended: false },
    ]
  }

  // Every other faculty draws its list from the catalogue; which providers to feature is
  // the provider's own `beginnerRecommended`, and the rest sort alphabetically below.
  const pool = activeDrawerFaculty.value === 'consciousness'
    ? allChatProvidersMetadata.value
    : activeDrawerFaculty.value === 'speech'
      ? allAudioSpeechProvidersMetadata.value
      : activeDrawerFaculty.value === 'hearing'
        ? allAudioTranscriptionProvidersMetadata.value
        : allVisionProvidersMetadata.value

  return pool.map(provider => ({
    id: provider.id,
    name: provider.localizedName || provider.name,
    isRecommended: provider.beginnerRecommended === true,
  }))
})

const recommendedProviders = computed(() => allFacultyProviders.value.filter(p => p.isRecommended))
const otherProviders = computed(() =>
  allFacultyProviders.value
    .filter(p => !p.isRecommended)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
)

function resolveModelsForFacultyProvider(faculty: FacultyName | null, provider: string, currentModel?: string): Array<{ id: string, name: string }> {
  if (!faculty || !provider)
    return []

  if (faculty === 'artistry') {
    if (provider === 'none') {
      return [
        { id: 'none', name: 'None (Disabled)' },
      ]
    }

    const driver = getArtistryDriver(provider)
    if (driver) {
      // A driver that renders from an imported graph picks from its own workflow library.
      if (driver.workflows) {
        const saved = artistrySettingsStore.get(provider).workflows
        const workflows = Array.isArray(saved)
          ? saved as Array<{ id: string, name?: string, exposedFields?: Record<string, string[]> }>
          : []
        if (workflows.length === 0) {
          return [
            { id: '', name: 'Default Workflow (or configure in its settings)' },
          ]
        }
        return workflows.map(wf => ({
          id: wf.id,
          name: `${wf.name} (${Object.values(wf.exposedFields || {}).reduce((n, arr) => n + (arr?.length || 0), 0)} exposed fields)`,
        }))
      }

      const listed = remoteArtistryModels.value[provider]?.length
        ? remoteArtistryModels.value[provider]
        : (driver.models ?? [])
      return listed.map(model => ({
        id: model.id,
        name: model.price
          ? `${model.name} (${model.price})`
          : model.name,
      }))
    }
  }

  // Every other faculty asks the catalogue: the models a provider declares for this
  // faculty, then any model the user configured for it, then whatever it listed itself.
  const result: Array<{ id: string, name: string }> = []

  for (const model of getProviderDefinition(provider)?.taskModels?.[faculty] ?? []) {
    result.push({ id: model.id, name: model.name })
  }

  const configuredModel = providersStore.getProviderConfig(provider)?.model as string | undefined
  if (configuredModel && !result.some(entry => entry.id === configuredModel)) {
    result.push({ id: configuredModel, name: `${configuredModel} (Configured Model)` })
  }

  const listed = providersStore.getModelsForProvider(provider)
  const visionModels = faculty === 'vision'
    ? listed.filter(model => model.capabilities?.includes('vision'))
    : listed
  for (const model of visionModels.length > 0
    ? visionModels
    : listed) {
    if (!result.some(entry => entry.id === model.id)) {
      result.push({ id: model.id, name: model.name || model.id })
    }
  }

  if (currentModel && !result.some(entry => entry.id === currentModel)) {
    result.unshift({ id: currentModel, name: `${currentModel} (Current)` })
  }

  return result
}

const primaryProviderModels = computed(() => resolveModelsForFacultyProvider(activeDrawerFaculty.value, tempPrimaryProvider.value, tempPrimaryModel.value))
const fallbackProviderModels = computed(() => resolveModelsForFacultyProvider(activeDrawerFaculty.value, tempFallbackProvider.value, tempFallbackModel.value))

interface VoiceOption {
  id: string
  name: string
  group?: string
}

/**
 * The voices a speech provider offers: what it declares, then whatever it has listed.
 *
 * Nothing is chosen here — a picker renders this list and the user picks from it.
 */
function voicesForSpeechProvider(provider: string): VoiceOption[] {
  const result: VoiceOption[] = []

  for (const voice of getProviderDefinition(provider)?.taskVoices?.speech ?? []) {
    result.push({ id: voice.id, name: voice.name, group: voice.group })
  }

  for (const voice of speechStore.availableVoices[provider] || []) {
    if (!result.some(existing => existing.id === voice.id)) {
      result.push({
        id: voice.id,
        name: voice.name
          ? `${voice.name}${voice.languages?.[0]?.title
            ? ` (${voice.languages[0].title})`
            : ''}`
          : voice.id,
        group: 'Provider Remote Voices',
      })
    }
  }

  return result
}

const primarySpeechVoices = computed<VoiceOption[]>(() => {
  if (activeDrawerFaculty.value !== 'speech')
    return []

  const p = tempPrimaryProvider.value
  const result: VoiceOption[] = []

  // If user profile has a configured voice, offer it
  if (userProfileStore.voiceProfileId) {
    result.push({
      id: userProfileStore.voiceProfileId,
      name: `User Configured Voice (${userProfileStore.voiceProfileId})`,
      group: 'User Profile',
    })
  }

  // If Audio Studio has virtual voice profiles saved
  if (speechStore.savedVoiceProfiles && speechStore.savedVoiceProfiles.length > 0) {
    for (const vp of speechStore.savedVoiceProfiles) {
      result.push({
        id: vp.id,
        name: `${vp.name} (Virtual Voice)`,
        group: 'Audio Studio Profiles',
      })
    }
  }

  for (const voice of voicesForSpeechProvider(p)) {
    if (!result.some(existing => existing.id === voice.id))
      result.push(voice)
  }

  return result
})

const primarySpeechVoiceGroups = computed(() => {
  const groups: Record<string, VoiceOption[]> = {}
  for (const v of primarySpeechVoices.value) {
    const g = v.group || 'Standard Voices'
    if (!groups[g])
      groups[g] = []
    groups[g].push(v)
  }
  return groups
})

const fallbackSpeechVoices = computed<VoiceOption[]>(() =>
  activeDrawerFaculty.value === 'speech'
    ? voicesForSpeechProvider(tempFallbackProvider.value)
    : [],
)

// Proactively fetch models when primary provider changes
watch(tempPrimaryProvider, async (p) => {
  if (p) {
    if (activeDrawerFaculty.value === 'consciousness' || activeDrawerFaculty.value === 'vision') {
      await providersStore.fetchModelsForProvider(p)
    }
    else if (activeDrawerFaculty.value === 'artistry') {
      await refreshArtistryModels(p)
    }
    else if (activeDrawerFaculty.value === 'speech') {
      // Loading the voices is all this does: which voice to use is the user's choice.
      await speechStore.loadVoicesForProvider(p)
    }
  }
})

watch(tempFallbackProvider, async (p) => {
  if (p) {
    if (activeDrawerFaculty.value === 'consciousness' || activeDrawerFaculty.value === 'vision') {
      await providersStore.fetchModelsForProvider(p)
    }
    else if (activeDrawerFaculty.value === 'artistry') {
      await refreshArtistryModels(p)
    }
  }
})

function openDrawer(faculty: FacultyName) {
  activeDrawerFaculty.value = faculty
  const conf = defaults.value[faculty]

  // Nothing is chosen here: the drawer opens on whatever the user stored, blank included.
  tempPrimaryProvider.value = conf.primaryProvider
  tempPrimaryModel.value = conf.primaryModel
  tempPrimaryVoiceId.value = conf.primaryVoiceId || ''
  tempFallbackProvider.value = conf.fallbackProvider
  tempFallbackModel.value = conf.fallbackModel
  tempFallbackVoiceId.value = conf.fallbackVoiceId || ''
  tempAutoFailover.value = conf.autoFailover
  tempTriggers.value = [...conf.failoverTriggers]
  tempNotificationStyle.value = conf.notificationStyle
  tempRecoveryInterval.value = conf.recoveryIntervalMinutes

  const primaryProv = conf.primaryProvider
  const fallbackProv = conf.fallbackProvider

  if (faculty === 'consciousness' || faculty === 'vision') {
    if (primaryProv)
      providersStore.fetchModelsForProvider(primaryProv)
    if (fallbackProv)
      providersStore.fetchModelsForProvider(fallbackProv)
  }
  else if (faculty === 'artistry') {
    if (primaryProv)
      refreshArtistryModels(primaryProv)
    if (fallbackProv)
      refreshArtistryModels(fallbackProv)
  }
  else if (faculty === 'speech') {
    if (primaryProv)
      speechStore.loadVoicesForProvider(primaryProv)
    if (fallbackProv)
      speechStore.loadVoicesForProvider(fallbackProv)
  }
}

function closeDrawer() {
  activeDrawerFaculty.value = null
}

function toggleTrigger(trigger: FailoverTrigger) {
  const idx = tempTriggers.value.indexOf(trigger)
  if (idx >= 0)
    tempTriggers.value.splice(idx, 1)
  else
    tempTriggers.value.push(trigger)
}

function saveDrawer() {
  if (!activeDrawerFaculty.value)
    return

  const f = activeDrawerFaculty.value
  facultyDefaultsStore.setPrimary(
    f,
    tempPrimaryProvider.value,
    tempPrimaryModel.value,
    f === 'speech'
      ? tempPrimaryVoiceId.value
      : undefined,
  )
  facultyDefaultsStore.setFallback(
    f,
    tempFallbackProvider.value,
    tempFallbackModel.value,
    f === 'speech'
      ? tempFallbackVoiceId.value
      : undefined,
  )
  facultyDefaultsStore.setCircuitBreaker(f, tempAutoFailover.value, tempTriggers.value)
  facultyDefaultsStore.setNotificationStyle(f, tempNotificationStyle.value)
  facultyDefaultsStore.setRecoveryInterval(f, tempRecoveryInterval.value)

  toast.success(`Saved fallback settings for ${f}`)
  closeDrawer()
}

function handleResetToFactorySafe() {
  facultyDefaultsStore.resetToFactorySafe()
  toast.success('Reset to Factory Safe defaults: MiMo, Pollinations, Kokoro, Whisper & WD14!')
}

function handleGlobalCircuitBreakerToggle() {
  const nextState = !isGlobalCircuitBreakerEnabled.value
  for (const f of [
    'consciousness',
    'speech',
    'hearing',
    'artistry',
  ] as FacultyName[]) {
    facultyDefaultsStore.setCircuitBreaker(f, nextState)
  }
  toast.info(`Global Circuit Breaker ${nextState ? 'Enabled' : 'Disabled'}`)
}

function simulateFailover() {
  showSimulatedToast.value = true
  setTimeout(() => {
    showSimulatedToast.value = false
  }, 6000)
}
</script>

<template>
  <div flex="~ col gap-4" relative>
    <!-- Main Card Container -->
    <div
      class="border border-cyan-500/20 rounded-2xl from-cyan-500/5 via-neutral-500/5 to-neutral-500/10 bg-gradient-to-b p-4 shadow-sm dark:border-cyan-400/20 dark:from-cyan-400/5 sm:p-5"
    >
      <!-- Header Row -->
      <div class="flex flex-col gap-3 border-b border-neutral-200/60 pb-4 sm:flex-row sm:items-center sm:justify-between dark:border-neutral-800/80">
        <div class="flex items-start gap-3">
          <div class="mt-0.5 size-9 flex shrink-0 items-center justify-center border border-cyan-500/30 rounded-xl bg-cyan-500/15 text-cyan-600 dark:border-cyan-400/30 dark:bg-cyan-400/15 dark:text-cyan-300">
            <div class="i-solar:shield-star-bold-duotone size-5" />
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h2 class="text-sm text-neutral-900 font-bold sm:text-base dark:text-neutral-100">
                Global Faculties & Resilient Fallbacks
              </h2>
              <span class="border border-emerald-500/30 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-700 font-bold dark:bg-emerald-400/15 dark:text-emerald-300">
                Active
              </span>
            </div>
            <p class="mt-0.5 text-xs text-neutral-600 leading-relaxed dark:text-neutral-400">
              Default AI engines used whenever cards inherit settings, or as immediate safety-nets if your primary API hits quota limits (429/401/outage).
            </p>
          </div>
        </div>

        <!-- Global Actions -->
        <div class="flex items-center self-start gap-3 pt-1 sm:self-auto sm:pt-0">
          <button
            type="button"
            class="flex items-center gap-1.5 border border-emerald-500/30 rounded-lg bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-700 font-semibold transition-all hover:bg-emerald-500/20 dark:text-emerald-300"
            @click="handleResetToFactorySafe"
          >
            <div class="i-solar:restart-bold size-3.5" />
            <span>Reset to Factory Safe</span>
          </button>

          <button
            type="button"
            :class="[
              'px-2.5 py-1 text-xs font-semibold rounded-lg border transition-all flex items-center gap-1.5',
              isGlobalCircuitBreakerEnabled
                ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
                : 'bg-neutral-200 dark:bg-neutral-800 text-neutral-500 border-neutral-300 dark:border-neutral-700',
            ]"
            @click="handleGlobalCircuitBreakerToggle"
          >
            <div class="i-solar:bolt-circle-bold-duotone size-3.5" />
            <span>Circuit Breaker: {{ isGlobalCircuitBreakerEnabled ? 'ON' : 'OFF' }}</span>
          </button>
        </div>
      </div>

      <!-- 5-Faculty Matrix Cards Grid -->
      <div class="grid grid-cols-1 mt-4 gap-3 lg:grid-cols-5 sm:grid-cols-2">
        <div
          v-for="faculty in facultiesList"
          :key="faculty.id"
          class="group relative cursor-pointer border border-neutral-200/80 rounded-xl bg-white/70 p-3.5 transition-all dark:border-neutral-800/80 hover:border-cyan-500/50 dark:bg-neutral-900/60 hover:shadow-md dark:hover:bg-neutral-800/50"
          @click="openDrawer(faculty.id)"
        >
          <!-- Faculty Title Row -->
          <div class="mb-2 flex items-center justify-between gap-1">
            <div class="flex items-center gap-1.5 text-xs text-neutral-800 font-bold dark:text-neutral-200">
              <span class="text-sm">{{ faculty.icon }}</span>
              <span>{{ faculty.name }}</span>
            </div>
            <div class="size-2 rounded-full bg-emerald-500" title="Operational" />
          </div>

          <!-- Primary & Fallback Stack -->
          <div class="text-xs space-y-2">
            <div>
              <span class="block text-[10px] text-neutral-500 font-semibold uppercase">Primary Default</span>
              <div class="truncate text-xs text-neutral-900 font-medium transition-colors dark:text-neutral-200 group-hover:text-cyan-600 dark:group-hover:text-cyan-300">
                {{ faculty.primaryLabel }}
              </div>
            </div>

            <div class="border-t border-neutral-100 pt-1 dark:border-neutral-800/80">
              <div class="flex items-center justify-between text-[10px] text-cyan-600 font-semibold uppercase dark:text-cyan-400">
                <span>Safety Fallback</span>
                <span class="text-[9px] text-emerald-600 font-mono dark:text-emerald-400">Ready</span>
              </div>
              <div class="truncate text-xs text-neutral-600 font-medium dark:text-neutral-400">
                {{ faculty.fallbackLabel }}
              </div>
            </div>
          </div>

          <!-- Footer status pill -->
          <div class="mt-2.5 flex items-center justify-between border-t border-neutral-100 pt-2 text-[11px] text-neutral-400 dark:border-neutral-800/60">
            <span class="text-[10px] text-emerald-600 font-mono dark:text-emerald-400">
              {{ defaults[faculty.id].autoFailover ? 'Auto-Failover ON' : 'Manual Only' }}
            </span>
            <div class="i-solar:settings-bold-duotone size-3.5 text-cyan-600 transition-transform group-hover:scale-110 dark:text-cyan-400" />
          </div>
        </div>
      </div>

      <!-- Footer Help & Test Trigger -->
      <div class="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200/60 pt-3 text-xs dark:border-neutral-800/80">
        <div class="flex items-center gap-1.5 text-neutral-500 dark:text-neutral-400">
          <div class="i-solar:info-circle-bold-duotone size-3.5 text-cyan-500" />
          <span>Character Cards override these defaults when explicit engines are assigned.</span>
        </div>
        <button
          type="button"
          class="flex items-center gap-1 border border-amber-500/30 rounded bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-700 font-semibold transition-all hover:bg-amber-500/20 dark:text-amber-300"
          @click="simulateFailover"
        >
          <div class="i-solar:bolt-bold size-3" />
          <span>Simulate 429 Failover</span>
        </button>
      </div>
    </div>

    <!-- Simulated Failover Notification Toast -->
    <div
      v-if="showSimulatedToast"
      class="border border-amber-500/40 rounded-xl bg-amber-500/10 p-3 shadow-lg backdrop-blur-md dark:bg-neutral-900"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="flex items-start gap-2.5">
          <div class="size-6 flex shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-600 dark:text-amber-400">
            ⚡
          </div>
          <div>
            <div class="flex items-center gap-2 text-xs text-neutral-900 font-bold dark:text-neutral-100">
              <span>Circuit Breaker Activated</span>
              <span class="border border-amber-500/30 rounded bg-amber-500/20 px-1.5 py-0.2 text-[10px] text-amber-700 font-mono dark:text-amber-300">
                HTTP 429 Quota
              </span>
            </div>
            <p class="mt-0.5 text-xs text-neutral-700 dark:text-neutral-300">
              Primary model quota reached. Seamlessly answered via <strong>{{ defaults.consciousness.fallbackProvider }}</strong> fallback.
            </p>
          </div>
        </div>
        <button type="button" class="text-xs text-neutral-400 hover:text-neutral-200" @click="showSimulatedToast = false">
          ✕
        </button>
      </div>
    </div>

    <!-- Expandable Faculty Configuration Drawer / Modal -->
    <div
      v-if="activeDrawerFaculty"
      class="border border-cyan-500/30 rounded-2xl bg-white p-5 shadow-xl transition-all space-y-4 dark:border-cyan-400/30 dark:bg-neutral-950"
    >
      <!-- Drawer Header with Active Companion Breadcrumb -->
      <div class="flex flex-col gap-2 border-b border-neutral-200 pb-3 sm:flex-row sm:items-center sm:justify-between dark:border-neutral-800">
        <div class="flex items-center gap-2">
          <span class="text-xl">⚙️</span>
          <div>
            <div class="flex items-center gap-2">
              <h3 class="text-sm text-neutral-900 font-bold capitalize dark:text-neutral-100">
                {{ activeDrawerFaculty }} Configuration & Failover
              </h3>
              <!-- Active Card Contextual Badge -->
              <span class="border border-neutral-200 rounded px-2 py-0.5 text-[10px] text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
                Active Card ({{ activeCharacterName }}): {{ activeCardOverrideText }}
              </span>
            </div>
            <p class="text-xs text-neutral-500 dark:text-neutral-400">
              Configure primary default engine, automated fallback safety net, and failover trigger rules.
            </p>
          </div>
        </div>
        <button
          type="button"
          class="size-7 flex items-center self-start justify-center rounded-lg bg-neutral-100 text-neutral-500 sm:self-auto dark:bg-neutral-900 hover:bg-neutral-200 dark:text-neutral-400 dark:hover:bg-neutral-800"
          @click="closeDrawer"
        >
          ✕
        </button>
      </div>

      <!-- Engine Selectors: Dual Pairs (Primary Pair + Fallback Pair) -->
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <!-- 1. Primary Global Default Engine Pair / Triplet -->
        <div class="border border-neutral-200/80 rounded-xl bg-neutral-50/50 p-3.5 space-y-2 dark:border-neutral-800/80 dark:bg-neutral-900/40">
          <div class="flex items-center justify-between text-xs text-neutral-800 font-semibold dark:text-neutral-200">
            <span>Primary Global Default Engine</span>
            <span class="text-[10px] text-neutral-400">Used when cards inherit</span>
          </div>

          <!-- If Speech: 3 dropdowns (Provider, Model, Voice) -->
          <div v-if="activeDrawerFaculty === 'speech'" class="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase">Provider</label>
              <select
                v-model="tempPrimaryProvider"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <optgroup v-if="recommendedProviders.length > 0" label="Recommended Starters (Free & Local)">
                  <option v-for="p in recommendedProviders" :key="p.id" :value="p.id">
                    {{ p.name }}
                  </option>
                </optgroup>
                <optgroup v-if="otherProviders.length > 0" label="All Available Providers">
                  <option v-for="p in otherProviders" :key="p.id" :value="p.id">
                    {{ p.name }}
                  </option>
                </optgroup>
              </select>
            </div>

            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase">Model</label>
              <select
                v-if="primaryProviderModels.length > 0"
                v-model="tempPrimaryModel"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <option v-for="m in primaryProviderModels" :key="m.id" :value="m.id">
                  {{ m.name }}
                </option>
              </select>
              <input
                v-else
                v-model="tempPrimaryModel"
                type="text"
                placeholder="Model ID (or default)"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
            </div>

            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase">Voice (Default Voice)</label>
              <select
                v-if="primarySpeechVoices.length > 0"
                v-model="tempPrimaryVoiceId"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <optgroup v-for="(vList, gName) in primarySpeechVoiceGroups" :key="gName" :label="gName">
                  <option v-for="v in vList" :key="v.id" :value="v.id">
                    {{ v.name }}
                  </option>
                </optgroup>
              </select>
              <input
                v-else
                v-model="tempPrimaryVoiceId"
                type="text"
                placeholder="Voice ID (e.g. af_heart)"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
            </div>
          </div>

          <!-- Other faculties: 2 dropdowns (Provider, Model) -->
          <div v-else class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase">Provider</label>
              <select
                v-model="tempPrimaryProvider"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <optgroup v-if="recommendedProviders.length > 0" label="Recommended Starters (Free & Local)">
                  <option v-for="p in recommendedProviders" :key="p.id" :value="p.id">
                    {{ p.name }}
                  </option>
                </optgroup>
                <optgroup v-if="otherProviders.length > 0" label="All Available Providers">
                  <option v-for="p in otherProviders" :key="p.id" :value="p.id">
                    {{ p.name }}
                  </option>
                </optgroup>
              </select>
            </div>

            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase">Model / Preset</label>
              <select
                v-if="primaryProviderModels.length > 0"
                v-model="tempPrimaryModel"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <option v-for="m in primaryProviderModels" :key="m.id" :value="m.id">
                  {{ m.name }}
                </option>
              </select>
              <input
                v-else
                v-model="tempPrimaryModel"
                type="text"
                placeholder="Model ID (or leave blank)"
                class="w-full border border-neutral-300 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
            </div>
          </div>
        </div>

        <!-- 2. Automated Safety Fallback Engine Pair / Streamlined Single Selector -->
        <div class="border border-cyan-500/30 rounded-xl bg-cyan-500/5 p-3.5 space-y-2 dark:border-cyan-400/30 dark:bg-cyan-400/5">
          <div class="flex items-center justify-between text-xs text-cyan-700 font-semibold dark:text-cyan-300">
            <span>Automated Safety Fallback Engine</span>
            <span class="text-[10px] text-emerald-600 font-mono dark:text-emerald-400">Zero-sign-up safe</span>
          </div>

          <!-- The fallback is the user's own choice: provider, then model, then voice. -->
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase dark:text-neutral-400">Fallback Provider</label>
              <select
                v-model="tempFallbackProvider"
                class="w-full border border-cyan-500/40 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-cyan-500/40 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <optgroup v-if="recommendedProviders.length > 0" label="Recommended Fallbacks (Free & Local)">
                  <option v-for="f in recommendedProviders" :key="f.id" :value="f.id">
                    {{ f.name }}
                  </option>
                </optgroup>
                <optgroup v-if="otherProviders.length > 0" label="All Available Providers">
                  <option v-for="f in otherProviders" :key="f.id" :value="f.id">
                    {{ f.name }}
                  </option>
                </optgroup>
              </select>
            </div>

            <div>
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase dark:text-neutral-400">Fallback Model</label>
              <select
                v-if="fallbackProviderModels.length > 0"
                v-model="tempFallbackModel"
                class="w-full border border-cyan-500/40 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-cyan-500/40 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <option v-for="m in fallbackProviderModels" :key="m.id" :value="m.id">
                  {{ m.name }}
                </option>
              </select>
              <input
                v-else
                v-model="tempFallbackModel"
                type="text"
                placeholder="Model ID (or default)"
                class="w-full border border-cyan-500/40 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-cyan-500/40 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
            </div>

            <div v-if="activeDrawerFaculty === 'speech'">
              <label class="mb-1 block text-[10px] text-neutral-500 font-semibold uppercase dark:text-neutral-400">Fallback Voice</label>
              <select
                v-if="fallbackSpeechVoices.length > 0"
                v-model="tempFallbackVoiceId"
                class="w-full border border-cyan-500/40 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-cyan-500/40 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
                <option v-for="voice in fallbackSpeechVoices" :key="voice.id" :value="voice.id">
                  {{ voice.name }}
                </option>
              </select>
              <input
                v-else
                v-model="tempFallbackVoiceId"
                type="text"
                placeholder="Voice ID"
                class="w-full border border-cyan-500/40 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-cyan-500/40 focus:border-cyan-500 dark:bg-neutral-900 dark:text-neutral-100 focus:outline-none"
              >
            </div>
          </div>
        </div>
      </div>

      <!-- Failover Trigger Checklist -->
      <div class="border border-neutral-200/80 rounded-xl bg-neutral-50/50 p-3.5 space-y-2.5 dark:border-neutral-800/80 dark:bg-neutral-900/40">
        <div class="flex items-center justify-between">
          <span class="text-xs text-neutral-800 font-bold dark:text-neutral-200">Failover Trigger Conditions</span>
          <label class="flex cursor-pointer items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
            <input v-model="tempAutoFailover" type="checkbox" class="rounded text-cyan-500">
            <span>Enable Circuit Breaker</span>
          </label>
        </div>

        <div class="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
          <label class="flex cursor-pointer items-center gap-2 text-neutral-700 dark:text-neutral-300">
            <input
              type="checkbox"
              :checked="tempTriggers.includes('quota')"
              class="rounded text-cyan-500"
              @change="toggleTrigger('quota')"
            >
            <span>HTTP 429: Rate Limit / Quota Exhaustion</span>
          </label>
          <label class="flex cursor-pointer items-center gap-2 text-neutral-700 dark:text-neutral-300">
            <input
              type="checkbox"
              :checked="tempTriggers.includes('auth')"
              class="rounded text-cyan-500"
              @change="toggleTrigger('auth')"
            >
            <span>HTTP 401/403: Expired / Invalid Key</span>
          </label>
          <label class="flex cursor-pointer items-center gap-2 text-neutral-700 dark:text-neutral-300">
            <input
              type="checkbox"
              :checked="tempTriggers.includes('server_error')"
              class="rounded text-cyan-500"
              @change="toggleTrigger('server_error')"
            >
            <span>HTTP 500/503: Provider Outage</span>
          </label>
          <label class="flex cursor-pointer items-center gap-2 text-neutral-700 dark:text-neutral-300">
            <input
              type="checkbox"
              :checked="tempTriggers.includes('timeout')"
              class="rounded text-cyan-500"
              @change="toggleTrigger('timeout')"
            >
            <span>Network Timeout (>15 seconds)</span>
          </label>
        </div>
      </div>

      <!-- Notification & Recovery -->
      <div class="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
        <div class="space-y-1">
          <label class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400">User Notification Style</label>
          <select
            v-model="tempNotificationStyle"
            class="w-full border border-neutral-300 rounded-lg bg-neutral-50 px-2.5 py-1.5 text-xs text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
          >
            <option value="toast">
              Subtle Toast ("Switched to fallback")
            </option>
            <option value="badge">
              Inline Badge on Assistant Message
            </option>
            <option value="silent">
              Silent (No visible alert)
            </option>
          </select>
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400">Automatic Primary Recovery</label>
          <select
            v-model="tempRecoveryInterval"
            class="w-full border border-neutral-300 rounded-lg bg-neutral-50 px-2.5 py-1.5 text-xs text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
          >
            <option :value="15">
              Retry Primary every 15 minutes
            </option>
            <option :value="60">
              Retry Primary every 1 hour
            </option>
            <option :value="0">
              Stay on Fallback until manual reset
            </option>
          </select>
        </div>
      </div>

      <!-- Drawer Footer with Playground Bridge Link -->
      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-3 dark:border-neutral-800">
        <!-- Left: Playground Bridge Link -->
        <RouterLink
          :to="facultyPlaygroundRoute"
          class="inline-flex items-center gap-1.5 border border-neutral-300 rounded-lg px-3 py-1.5 text-xs text-neutral-700 font-semibold transition-all dark:border-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
        >
          <div class="i-solar:tuning-square-2-bold-duotone size-4 text-cyan-600 dark:text-cyan-400" />
          <span>Open Full {{ activeDrawerFaculty }} Playground →</span>
        </RouterLink>

        <!-- Right: Actions -->
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="rounded-lg bg-neutral-100 px-3 py-1.5 text-xs text-neutral-700 font-medium dark:bg-neutral-900 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-800"
            @click="closeDrawer"
          >
            Cancel
          </button>
          <button
            type="button"
            class="rounded-lg bg-cyan-600 px-4 py-1.5 text-xs text-white font-bold dark:bg-cyan-500 hover:bg-cyan-500 dark:text-neutral-950 dark:hover:bg-cyan-400"
            @click="saveDrawer"
          >
            Apply to System
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
