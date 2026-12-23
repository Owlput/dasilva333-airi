<script setup lang="ts">
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { VoiceInfo } from '../../../../../../stores/providers'

import { errorMessageFrom } from '@moeru/std'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import CompanionBubble from '../components/companion-bubble.vue'

import { getStarterCharacter, STARTER_CHARACTERS } from '../../../../../../constants/prompts/character-defaults'
import { activateEngine, isEngineLoaded } from '../../../../../../libs/inference'
import { useSpeechStore } from '../../../../../../stores/modules/speech'
import { useProvidersStore } from '../../../../../../stores/providers'
import { getProviderDefinition } from '../../../../../../stores/providers/catalog'
import { useSettingsUserProfile } from '../../../../../../stores/settings/user-profile'
import { getOnboardingCardData } from '../../card-data'
import { useOnboardingV2Draft } from '../draft-store'
import { onboardingV2GateKey } from '../gate'

// V2 onboarding — Step 6: Contextual Speech (Her Voice Studio Setup).

const draftStore = useOnboardingV2Draft()
const providersStore = useProvidersStore()
const speechStore = useSpeechStore()
const userProfileStore = useSettingsUserProfile()

const USER_TOKEN_REGEX = /(?<!\{)\{user\}(?!\})/g

// Nothing is chosen for the user: the step starts on whatever they stored, blank included.
const selectedProvider = ref<string>(draftStore.state.speech.provider || '')
const selectedModel = ref<string>(draftStore.state.speech.model || '')
const selectedVoice = ref<string>(draftStore.state.speech.voiceId || '')

const showApiKey = ref(false)
const apiKeyInput = ref('')

const isDownloading = ref(false)
const downloadProgress = ref(0)
const downloadStatusText = ref('')
const downloadError = ref('')
const isEngineReady = ref(false)

const speed = ref(1.0)
const pitch = ref(1.0)
const userSpeed = ref(draftStore.state.userProfile.rate ?? 1.0)
const userPitch = ref(draftStore.state.userProfile.pitch ?? 1.0)
const isPlayingCompanion = ref(false)
const isPlayingUser = ref(false)
const selectedUserVoice = ref<string>(userProfileStore.voiceProfileId || draftStore.state.userProfile.voiceProfileId || '')
const isHFTokenModalOpen = ref(false)

function openHFTokenPage() {
  isHFTokenModalOpen.value = false
  window.open('https://huggingface.co/settings/tokens', '_blank')
}

const isLocalProvider = computed(() =>
  Boolean(selectedProvider.value) && providersStore.getProviderMetadata(selectedProvider.value)?.deployment === 'local',
)

// Dynamic models & listVoices queries from stores
const providerModels = computed(() => providersStore.getModelsForProvider(selectedProvider.value) || [])
const providerVoices = computed(() => speechStore.getVoicesForProvider(selectedProvider.value) || [])

// Auto-fill API credentials from saved provider instances and trigger dynamic model/voice fetching
watch(selectedProvider, async (providerId) => {
  if (!providerId)
    return

  // 1. Pre-fill API key from saved credentials
  const config = providersStore.getProviderConfig(providerId)
  if (config?.apiKey) {
    apiKeyInput.value = String(config.apiKey)
  }
  else {
    apiKeyInput.value = ''
  }

  // 2. Fetch models and listVoices dynamically if non-local cloud provider
  if (!isLocalProvider.value) {
    void providersStore.fetchModelsForProvider(providerId)
    void speechStore.loadVoicesForProvider(providerId)
  }
  else {
    void checkEngineReadiness()
  }
}, { immediate: true })

watch(apiKeyInput, (val) => {
  if (!isLocalProvider.value && val.trim()) {
    providersStore.providers[selectedProvider.value] = {
      ...providersStore.providers[selectedProvider.value],
      apiKey: val.trim(),
    }
  }
})

const showHfTokenInput = ref(false)
const hfTokenInput = ref(typeof localStorage !== 'undefined'
  ? localStorage.getItem('settings/connection/hf-token') || ''
  : '')

function saveHfToken() {
  if (typeof localStorage !== 'undefined') {
    if (hfTokenInput.value.trim()) {
      localStorage.setItem('settings/connection/hf-token', hfTokenInput.value.trim())
    }
    else {
      localStorage.removeItem('settings/connection/hf-token')
    }
  }
}

const resolvedPersona = computed(() => {
  const persona = draftStore.state.persona
  const userName = userProfileStore.name || 'Manager'

  if (persona.importedCardDraft) {
    const data = getOnboardingCardData(persona.importedCardDraft)
    if (!data)
      return { name: 'Companion', greeting: '' }
    const greeting = data.first_mes || data.greetings?.[0]
    return {
      name: data.nickname || data.name || 'Companion',
      greeting: greeting
        ? greeting.replace(USER_TOKEN_REGEX, userName)
        : '',
    }
  }

  const cardId = persona.cardId || 'default'
  if (STARTER_CHARACTERS[cardId]) {
    const p = getStarterCharacter(cardId)
    return {
      name: p.name,
      greeting: (p.greetings[0] || '').replace(USER_TOKEN_REGEX, userName),
    }
  }

  const d = STARTER_CHARACTERS.default
  return {
    name: d.name,
    greeting: (d.greetings[0] || '').replace(USER_TOKEN_REGEX, userName),
  }
})

const companionName = computed(() => resolvedPersona.value.name || 'Companion')
const userName = computed(() => userProfileStore.name || draftStore.state.userProfile.name || 'You')

const sampleText = ref('')
const userSampleText = ref('')

watch([resolvedPersona, userName], ([p, uName]) => {
  if (p.greeting) {
    sampleText.value = p.greeting
  }
  else {
    sampleText.value = `Hello ${uName}! I'm ${p.name}. Everything is ready — how do I sound?`
  }
  userSampleText.value = `Hey ${p.name}, I'm ${uName}! Looking forward to working with you.`
}, { immediate: true })

// Synchronize with transient onboarding draft store
if (!draftStore.state.speech.provider) {
  draftStore.setSpeech({
    provider: selectedProvider.value,
    model: selectedModel.value,
    voiceId: selectedVoice.value,
  })
}

watch([selectedProvider, selectedModel, selectedVoice], () => {
  draftStore.setSpeech({
    provider: selectedProvider.value,
    model: selectedModel.value,
    voiceId: selectedVoice.value,
  })
})

/** The speech providers the catalogue offers, split the way the step's tabs are. */
function speechProvidersFor(tab: 'local' | 'cloud') {
  return (providersStore.allAudioSpeechProvidersMetadata || [])
    .filter(provider => (provider.deployment === 'local') === (tab === 'local'))
}

// 1. Local engine cards: one per on-device provider the catalogue declares.
const localEngines = computed(() => speechProvidersFor('local').map(provider => ({
  id: provider.id,
  name: provider.localizedName || provider.name,
  icon: provider.icon || 'i-solar:microphone-bold-duotone',
  desc: provider.localizedDescription || provider.description,
})))

// 2. Remote providers, likewise from the catalogue.
const cloudProviders = computed(() => speechProvidersFor('cloud').map(provider => ({
  id: provider.id,
  name: provider.localizedName || provider.name,
  icon: provider.icon || 'i-solar:cloud-bold-duotone',
  consoleUrl: provider.consoleUrl || '',
})))

const activeConsoleUrl = computed(() =>
  providersStore.getProviderMetadata(selectedProvider.value)?.consoleUrl || '',
)

const availableModels = computed(() => {
  const providerId = selectedProvider.value
  if (!providerId)
    return []

  const declared = getProviderDefinition(providerId)?.taskModels?.speech ?? []
  if (declared.length > 0)
    return declared.map(model => ({ id: model.id, label: model.name }))

  return providerModels.value.map(model => ({ id: model.id, label: model.name || model.id }))
})

function getVoiceLanguage(voice: VoiceInfo): string | undefined {
  return 'lang' in voice && typeof voice.lang === 'string' ? voice.lang : undefined
}

const availableVoices = computed(() => {
  const providerId = selectedProvider.value
  if (!providerId)
    return []

  // The voices the provider has listed win: they include its cloned and remote voices.
  if (providerVoices.value.length > 0) {
    return providerVoices.value.map((voice) => {
      const lang = getVoiceLanguage(voice)
      return {
        id: voice.id,
        label: voice.name
          ? `${voice.name}${lang ? ` (${lang})` : ''}`
          : voice.id,
      }
    })
  }

  return (getProviderDefinition(providerId)?.taskVoices?.speech ?? [])
    .map(voice => ({ id: voice.id, label: voice.name }))
})

// Clear a pick the provider no longer offers; never choose one on the user's behalf.
watch(availableModels, (models) => {
  if (selectedModel.value && models.length > 0 && !models.some(m => m.id === selectedModel.value)) {
    selectedModel.value = ''
  }
}, { immediate: true })

watch(availableVoices, (voices) => {
  if (voices.length === 0)
    return
  if (selectedVoice.value && !voices.some(v => v.id === selectedVoice.value)) {
    selectedVoice.value = ''
  }
  if ((selectedUserVoice.value && !voices.some(v => v.id === selectedUserVoice.value)) || selectedUserVoice.value === selectedVoice.value) {
    selectedUserVoice.value = ''
  }
}, { immediate: true })

watch([selectedUserVoice, userSpeed, userPitch], ([val, rate, pitch]) => {
  if (val) {
    draftStore.setUserProfile({
      ...draftStore.state.userProfile,
      voiceProfileId: val,
      rate,
      pitch,
    })
  }
}, { immediate: true })

async function checkEngineReadiness() {
  // The definition names the engine; a provider with none needs no weights.
  const engineId = getProviderDefinition(selectedProvider.value)?.engine
  isEngineReady.value = engineId
    ? await isEngineLoaded(engineId)
    : true
}

async function activateAndDownloadEngine() {
  if (isDownloading.value)
    return

  isDownloading.value = true
  downloadProgress.value = 0
  downloadStatusText.value = 'Initializing weights download...'
  downloadError.value = ''

  try {
    const engineId = getProviderDefinition(selectedProvider.value)?.engine
    if (!engineId)
      throw new Error('The selected provider does not run on this device.')

    await activateEngine(engineId, {
      profileId: DEFAULT_PROVIDER_PROFILE_ID,
      model: selectedModel.value,
      onProgress: (p: ProgressPayload) => {
        downloadProgress.value = Math.round(p.percent ?? (p.loaded && p.total
          ? (p.loaded / p.total) * 100
          : 0))
        const legacyName = 'name' in p && typeof p.name === 'string' ? p.name : ''
        downloadStatusText.value = p.file || legacyName || p.message || 'Downloading voice weights...'
      },
    })

    isEngineReady.value = true
    downloadProgress.value = 100
    toast.success('Speech engine ready!')
  }
  catch (err: unknown) {
    console.error('[Step 6 Speech] Download error:', err)
    downloadError.value = errorMessageFrom(err) ?? 'Failed to download TTS weights'
    toast.error(downloadError.value)
    isEngineReady.value = false
  }
  finally {
    isDownloading.value = false
  }
}

async function refreshVoices() {
  toast.info('Refreshing voice list...')
  try {
    const voices = await speechStore.loadVoicesForProvider(selectedProvider.value)
    if (voices && voices.length > 0) {
      toast.success(`Discovered ${voices.length} voices`)
    }
    else {
      toast.info('Voice catalog loaded')
    }
  }
  catch (err: unknown) {
    toast.error(errorMessageFrom(err) ?? 'Could not load voices')
  }
}

async function handleApiKeyBlur() {
  if (!isLocalProvider.value && apiKeyInput.value.trim()) {
    providersStore.providers[selectedProvider.value] = {
      ...providersStore.providers[selectedProvider.value],
      apiKey: apiKeyInput.value.trim(),
    }
    await refreshVoices()
  }
}

function openConsole() {
  if (activeConsoleUrl.value) {
    window.open(activeConsoleUrl.value, '_blank')
  }
}

const audioPlayer = ref<HTMLAudioElement | null>(null)

async function togglePreview(target: 'companion' | 'user' = 'companion') {
  const isTargetPlaying = target === 'user'
    ? isPlayingUser
    : isPlayingCompanion

  if (isTargetPlaying.value) {
    if (audioPlayer.value) {
      audioPlayer.value.pause()
      audioPlayer.value = null
    }
    isPlayingCompanion.value = false
    isPlayingUser.value = false
    return
  }

  // Stop any active playing audio
  if (audioPlayer.value) {
    audioPlayer.value.pause()
    audioPlayer.value = null
  }
  isPlayingCompanion.value = false
  isPlayingUser.value = false

  // If local provider and not ready yet, trigger download automatically first
  if (isLocalProvider.value && !isEngineReady.value) {
    toast.info('Initializing TTS engine weights first...')
    await activateAndDownloadEngine()
    if (!isEngineReady.value) {
      return
    }
  }

  isTargetPlaying.value = true
  try {
    const textToSpeak = target === 'user'
      ? (userSampleText.value || `Hello ${companionName.value}! I am ${userName.value}.`)
      : (sampleText.value || `Hello ${userName.value}! I am ${companionName.value}. Everything is ready — how do I sound?`)
    const providerId = selectedProvider.value
    if (!providerId) {
      toast.error('Choose a speech provider first.')
      isTargetPlaying.value = false
      return
    }
    const voiceId = target === 'user'
      ? (selectedUserVoice.value || availableVoices.value[1]?.id || availableVoices.value[0]?.id || '')
      : (selectedVoice.value || availableVoices.value[0]?.id || '')
    const modelId = selectedModel.value || availableModels.value[0]?.id || ''

    const providerInstance = await providersStore.getProviderInstance<SpeechProviderWithExtraOptions<string, unknown>>(providerId)
    if (!providerInstance) {
      toast.error(`Speech provider "${providerId}" is not configured.`)
      isTargetPlaying.value = false
      return
    }

    toast.info(`Synthesizing ${target === 'user'
      ? userName.value
      : companionName.value}'s voice audio preview...`)
    const audioData = await speechStore.speech(
      providerInstance,
      modelId,
      textToSpeak,
      voiceId,
    )

    if (!audioData || audioData.byteLength === 0) {
      throw new Error('TTS provider returned empty audio buffer')
    }

    const blob = new Blob([audioData], { type: 'audio/wav' })
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    audioPlayer.value = audio

    audio.onended = () => {
      isTargetPlaying.value = false
      audioPlayer.value = null
    }
    audio.onerror = () => {
      isTargetPlaying.value = false
      audioPlayer.value = null
      toast.error('Audio playback error')
    }

    await audio.play()
  }
  catch (error: unknown) {
    console.error('[Step 6 Speech] Preview error:', error)
    const msg: string = errorMessageFrom(error) ?? ''
    const isGated = msg.includes('HTTP 401') || msg.includes('gated') || msg.includes('HF token') || msg.includes('huggingface')
    if (isGated) {
      isHFTokenModalOpen.value = true
    }
    else {
      toast.error(msg || 'Failed to synthesize voice preview.')
    }
    isTargetPlaying.value = false
  }
}

const gate = inject(onboardingV2GateKey, null)
onMounted(() => {
  gate?.setGate('speech', {
    canProceed: true,
    skipLabel: 'Skip Step',
  })
})
onBeforeUnmount(() => {
  gate?.clearGate('speech')
})
</script>

<template>
  <div class="h-full flex flex-col gap-4 overflow-hidden">
    <div class="flex-shrink-0">
      <h2 class="text-xl text-neutral-800 font-semibold md:text-2xl dark:text-neutral-100">
        Her Voice Studio
      </h2>
      <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
        Match the voice to the body & soul — local-first neural TTS or cloud studio.
      </p>
    </div>

    <CompanionBubble
      class="flex-shrink-0"
      message="Choose how your companion will sound! Local voices run 100% offline on your device, or connect a cloud provider to unlock custom voice clones."
    />

    <div class="min-h-0 flex flex-1 flex-col gap-4 overflow-y-auto pr-1">
      <!-- SECTION A: Local Hero Cards (Top Row) -->
      <div class="flex flex-col gap-2">
        <span class="px-1 text-xs text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">
          Local Built-in Engines
        </span>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <button
            v-for="engine in localEngines"
            :key="engine.id"
            :class="[
              'group relative flex flex-col justify-between border-2 rounded-xl p-3.5 text-left transition-all duration-300',
              selectedProvider === engine.id
                ? 'border-primary-500 bg-primary-500/5 shadow-lg shadow-primary-500/10 dark:border-primary-400'
                : 'border-neutral-200/60 bg-white/40 dark:border-neutral-800/80 dark:bg-neutral-900/40 hover:border-primary-500/50',
            ]"
            @click="selectedProvider = engine.id"
          >
            <div>
              <div class="flex items-center justify-between gap-2">
                <div
                  class="h-8 w-8 flex items-center justify-center rounded-lg"
                  :class="[selectedProvider === engine.id ? 'bg-primary-500/15' : 'bg-neutral-100 dark:bg-neutral-800']"
                >
                  <div class="h-5 w-5" :class="engine.icon" />
                </div>
              </div>
              <span class="mt-2 block text-xs text-neutral-800 font-bold dark:text-neutral-100">{{ engine.name }}</span>
              <p class="mt-1 text-[11px] text-neutral-500 leading-snug dark:text-neutral-400">
                {{ engine.desc }}
              </p>
            </div>
          </button>
        </div>
      </div>

      <!-- SECTION A2: Remote Cloud Providers (Mini-Card Grid) -->
      <div class="flex flex-col gap-2">
        <span class="px-1 text-xs text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">
          Remote Cloud Providers
        </span>
        <div class="grid grid-cols-2 gap-2 md:grid-cols-5 sm:grid-cols-4">
          <button
            v-for="provider in cloudProviders"
            :key="provider.id"
            :class="[
              'flex items-center gap-2 border rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition-all',
              selectedProvider === provider.id
                ? 'border-primary-500 bg-primary-500/10 text-primary-600 dark:border-primary-400 dark:text-primary-400'
                : 'border-neutral-200/60 bg-white/40 text-neutral-700 dark:border-neutral-800/80 dark:bg-neutral-900/40 dark:text-neutral-300 hover:border-primary-500/40',
            ]"
            @click="selectedProvider = provider.id"
          >
            <div :class="[provider.icon]" class="h-4 w-4 flex-shrink-0 text-sky-500" />
            <span class="truncate">{{ provider.name }}</span>
          </button>
        </div>
      </div>

      <!-- SECTION B: Model Selection & Provisioning Panel -->
      <div class="border border-neutral-200/60 rounded-xl bg-white/40 p-4 backdrop-blur-md space-y-3 dark:border-neutral-800/80 dark:bg-neutral-900/40">
        <div class="flex flex-col gap-1.5">
          <label class="text-[10px] text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">Active Model</label>
          <select
            v-model="selectedModel"
            class="w-full border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-200"
          >
            <option v-for="model in availableModels" :key="model.id" :value="model.id">
              {{ model.label }}
            </option>
          </select>
        </div>

        <!-- Local Provisioning Branch: Download Progress & Readiness Status -->
        <div v-if="isLocalProvider" class="flex flex-col gap-2 pt-1">
          <!-- Optional Hugging Face Token for gated models (like kyutai/pocket-tts voices) -->
          <div class="flex flex-col gap-1 rounded-lg bg-neutral-50/80 p-2.5 dark:bg-neutral-800/40">
            <button
              type="button"
              class="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
              @click="showHfTokenInput = !showHfTokenInput"
            >
              <div class="flex items-center gap-1.5">
                <div class="i-lobe-icons:huggingface h-3.5 w-3.5" />
                <span class="font-semibold">Hugging Face Token (for Pocket-TTS gated voices)</span>
              </div>
              <div :class="showHfTokenInput ? 'i-solar:alt-arrow-down-line-duotone' : 'i-solar:alt-arrow-right-line-duotone'" class="h-3.5 w-3.5" />
            </button>
            <div v-if="showHfTokenInput" class="flex gap-2 pt-1.5">
              <input
                v-model="hfTokenInput"
                type="password"
                placeholder="hf_..."
                class="flex-1 border border-neutral-200 rounded-lg bg-white px-3 py-1.5 text-xs font-mono outline-none dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-200"
                @input="saveHfToken"
              >
              <a
                href="https://huggingface.co/settings/tokens"
                target="_blank"
                class="flex items-center self-center gap-1 px-1 text-[11px] text-primary-500 font-semibold hover:underline"
              >
                <span>Get Token</span>
                <div class="i-solar:square-top-down-bold h-3 w-3" />
              </a>
            </div>
          </div>

          <div class="flex items-center justify-between">
            <button
              v-if="!isEngineReady && !isDownloading"
              class="flex items-center gap-1.5 rounded-lg bg-primary-500 px-3.5 py-1.5 text-xs text-white font-bold transition-transform active:scale-95 hover:bg-primary-600"
              @click="activateAndDownloadEngine"
            >
              <div class="i-solar:download-square-bold-duotone h-4 w-4" />
              <span>Activate & Download Engine</span>
            </button>

            <button
              v-else-if="isDownloading"
              disabled
              class="flex cursor-wait items-center gap-1.5 rounded-lg bg-primary-500/80 px-3.5 py-1.5 text-xs text-white font-bold"
            >
              <div class="i-solar:restart-square-bold h-4 w-4 animate-spin" />
              <span>Downloading Weights...</span>
            </button>

            <div v-else class="flex items-center gap-2">
              <span class="flex items-center gap-1 rounded-lg bg-emerald-500/15 px-3 py-1.5 text-xs text-emerald-600 font-bold dark:text-emerald-400">
                <div class="i-solar:check-circle-bold-duotone h-4 w-4" />
                Engine Initialized & Ready
              </span>
              <button
                class="border border-neutral-200 rounded-lg bg-neutral-100 px-2.5 py-1 text-[11px] text-neutral-600 font-semibold transition-colors dark:border-neutral-700 dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                title="Force re-download weights"
                @click="activateAndDownloadEngine"
              >
                Re-download
              </button>
            </div>

            <span v-if="isDownloading" class="text-xs text-primary-500 font-mono">{{ downloadProgress }}%</span>
          </div>

          <!-- Progress Bar & Status Text -->
          <div v-if="isDownloading" class="flex flex-col gap-1">
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
              <div class="h-full bg-primary-500 transition-all duration-300" :style="{ width: `${downloadProgress}%` }" />
            </div>
            <span v-if="downloadStatusText" class="truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500">{{ downloadStatusText }}</span>
          </div>

          <!-- Error Alert if failed -->
          <div v-if="downloadError" class="flex items-start gap-2 border border-red-500/30 rounded-lg bg-red-500/10 p-2.5 text-xs text-red-600 dark:text-red-400">
            <div class="i-solar:danger-triangle-bold-duotone mt-0.5 h-4 w-4 flex-shrink-0 text-red-500" />
            <div class="min-w-0 flex-1">
              <span class="font-bold">Download Failed:</span>
              <p class="mt-0.5 break-all text-[11px] leading-snug">
                {{ downloadError }}
              </p>
            </div>
            <button
              class="rounded bg-red-500/20 px-2 py-0.5 text-[10px] text-red-600 font-bold hover:bg-red-500/30 dark:text-red-300"
              @click="activateAndDownloadEngine"
            >
              Retry
            </button>
          </div>
        </div>

        <!-- Remote Provisioning Branch: Password API Key Input with Eye Toggle & Console Link -->
        <div v-else class="flex flex-col gap-1.5 pt-1">
          <label class="text-[10px] text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">API Credentials</label>
          <div class="flex items-center gap-2">
            <div class="relative flex-1">
              <input
                v-model="apiKeyInput"
                :type="showApiKey ? 'text' : 'password'"
                placeholder="Enter API Key (sk-...)"
                class="w-full border border-neutral-200 rounded-lg bg-white py-2 pl-3 pr-9 text-xs font-mono outline-none dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-200"
                @blur="handleApiKeyBlur"
                @keydown.enter="handleApiKeyBlur"
              >
              <button
                class="absolute right-2.5 top-1/2 text-neutral-400 -translate-y-1/2 hover:text-neutral-600 dark:hover:text-neutral-200"
                title="Toggle visibility"
                @click="showApiKey = !showApiKey"
              >
                <div :class="showApiKey ? 'i-solar:eye-closed-bold-duotone' : 'i-solar:eye-bold-duotone'" class="h-4 w-4" />
              </button>
            </div>

            <button
              v-if="activeConsoleUrl"
              class="h-9 flex items-center justify-center border border-neutral-200 rounded-lg bg-neutral-100 px-3 text-xs text-neutral-600 font-semibold transition-colors dark:border-neutral-700 dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
              title="Get API Key from provider console"
              @click="openConsole"
            >
              <div class="i-solar:export-bold-duotone mr-1 h-4 w-4 text-sky-500" />
              Console ↗
            </button>
          </div>
        </div>
      </div>

      <!-- SECTION C: Companion's Voice Profile -->
      <div class="border border-neutral-200/60 rounded-xl bg-white/40 p-4 backdrop-blur-md space-y-3 dark:border-neutral-800/80 dark:bg-neutral-900/40">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <div class="i-solar:heart-bold-duotone h-4 w-4 text-primary-500" />
            <span class="text-xs text-neutral-800 font-bold tracking-wider uppercase dark:text-neutral-200">
              {{ companionName }}'s Voice Profile
            </span>
          </div>
          <span class="rounded-full bg-primary-500/10 px-2 py-0.5 text-[10px] text-primary-600 font-bold dark:text-primary-400">
            Companion Voice
          </span>
        </div>

        <!-- Voice Dropdown + Load Voices Button -->
        <div class="flex flex-col gap-1.5">
          <label class="text-[10px] text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">Voice Persona</label>
          <div class="flex items-center gap-2">
            <select
              v-model="selectedVoice"
              class="flex-1 border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-200"
            >
              <option v-for="voice in availableVoices" :key="voice.id" :value="voice.id">
                {{ voice.label }}
              </option>
            </select>

            <button
              class="h-9 flex items-center gap-1.5 border border-neutral-200 rounded-lg bg-neutral-100 px-3 text-xs text-neutral-700 font-semibold transition-colors dark:border-neutral-700 dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
              title="Refresh voice catalog"
              @click="refreshVoices"
            >
              <div class="i-solar:restart-bold-duotone h-4 w-4 text-primary-500" />
              <span>Load Voices</span>
            </button>
          </div>
        </div>

        <!-- Speed & Pitch Sliders -->
        <div class="grid grid-cols-1 gap-4 border-t border-neutral-200/50 pt-2 sm:grid-cols-2 dark:border-neutral-800/50">
          <div class="flex flex-col gap-1">
            <div class="flex items-center justify-between text-[11px] text-neutral-600 font-semibold dark:text-neutral-300">
              <span>Speech Rate / Speed</span>
              <span class="text-primary-500 font-mono">{{ speed.toFixed(2) }}x</span>
            </div>
            <input
              v-model.number="speed"
              type="range"
              min="0.75"
              max="1.5"
              step="0.05"
              class="h-1.5 cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-primary-500 dark:bg-neutral-800"
            >
          </div>

          <div class="flex flex-col gap-1">
            <div class="flex items-center justify-between text-[11px] text-neutral-600 font-semibold dark:text-neutral-300">
              <span>Pitch Modifier</span>
              <span class="text-primary-500 font-mono">{{ pitch.toFixed(2) }}x</span>
            </div>
            <input
              v-model.number="pitch"
              type="range"
              min="0.75"
              max="1.5"
              step="0.05"
              class="h-1.5 cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-primary-500 dark:bg-neutral-800"
            >
          </div>
        </div>

        <!-- Live Audio Playground for Companion -->
        <div class="border-t border-neutral-200/50 pt-2 space-y-1.5 dark:border-neutral-800/50">
          <div class="flex items-center justify-between text-[10px] text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">
            <span>Audio Preview</span>
            <span class="text-[9px] font-normal lowercase">sample speech</span>
          </div>
          <div class="flex items-center gap-2">
            <input
              v-model="sampleText"
              type="text"
              class="flex-1 border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-200"
            >
            <button
              :class="[
                'flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold text-white transition-all active:scale-95 shadow-md shrink-0 cursor-pointer',
                isPlayingCompanion ? 'bg-amber-500 shadow-amber-500/20' : 'bg-primary-500 shadow-primary-500/20 hover:bg-primary-600',
              ]"
              @click="togglePreview('companion')"
            >
              <div :class="isPlayingCompanion ? 'i-solar:pause-bold' : 'i-solar:play-bold'" class="h-3.5 w-3.5" />
              {{ isPlayingCompanion ? 'Playing...' : 'Play Preview' }}
            </button>
          </div>
        </div>
      </div>

      <!-- SECTION D: User's Voice Profile (Producer Voice) -->
      <div class="border border-neutral-200/60 rounded-xl bg-white/40 p-4 backdrop-blur-md space-y-3 dark:border-neutral-800/80 dark:bg-neutral-900/40">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <div class="i-solar:user-speak-bold-duotone h-4 w-4 text-purple-500" />
            <span class="text-xs text-neutral-800 font-bold tracking-wider uppercase dark:text-neutral-200">
              {{ userName }}'s Voice Profile
            </span>
          </div>
          <span class="rounded-full bg-purple-500/10 px-2 py-0.5 text-[10px] text-purple-600 font-bold dark:text-purple-400">
            Producer / User Voice
          </span>
        </div>

        <!-- Voice Dropdown + Load Voices Button -->
        <div class="flex flex-col gap-1.5">
          <label class="text-[10px] text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">Voice Persona</label>
          <div class="flex items-center gap-2">
            <select
              v-model="selectedUserVoice"
              class="flex-1 border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 focus:border-purple-500 dark:bg-neutral-900 dark:text-neutral-200"
            >
              <option v-for="voice in availableVoices" :key="voice.id" :value="voice.id">
                {{ voice.label }}
              </option>
            </select>

            <button
              class="h-9 flex items-center gap-1.5 border border-neutral-200 rounded-lg bg-neutral-100 px-3 text-xs text-neutral-700 font-semibold transition-colors dark:border-neutral-700 dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
              title="Refresh voice catalog"
              @click="refreshVoices"
            >
              <div class="i-solar:restart-bold-duotone h-4 w-4 text-purple-500" />
              <span>Load Voices</span>
            </button>
          </div>
        </div>

        <!-- Speed & Pitch Sliders -->
        <div class="grid grid-cols-1 gap-4 border-t border-neutral-200/50 pt-2 sm:grid-cols-2 dark:border-neutral-800/50">
          <div class="flex flex-col gap-1">
            <div class="flex items-center justify-between text-[11px] text-neutral-600 font-semibold dark:text-neutral-300">
              <span>Speech Rate / Speed</span>
              <span class="text-purple-500 font-mono">{{ userSpeed.toFixed(2) }}x</span>
            </div>
            <input
              v-model.number="userSpeed"
              type="range"
              min="0.75"
              max="1.5"
              step="0.05"
              class="h-1.5 cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-purple-500 dark:bg-neutral-800"
            >
          </div>

          <div class="flex flex-col gap-1">
            <div class="flex items-center justify-between text-[11px] text-neutral-600 font-semibold dark:text-neutral-300">
              <span>Pitch Modifier</span>
              <span class="text-purple-500 font-mono">{{ userPitch.toFixed(2) }}x</span>
            </div>
            <input
              v-model.number="userPitch"
              type="range"
              min="0.75"
              max="1.5"
              step="0.05"
              class="h-1.5 cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-purple-500 dark:bg-neutral-800"
            >
          </div>
        </div>

        <!-- Live Audio Playground for User -->
        <div class="border-t border-neutral-200/50 pt-2 space-y-1.5 dark:border-neutral-800/50">
          <div class="flex items-center justify-between text-[10px] text-neutral-400 font-bold tracking-wider uppercase dark:text-neutral-500">
            <span>Audio Preview</span>
            <span class="text-[9px] font-normal lowercase">sample speech</span>
          </div>
          <div class="flex items-center gap-2">
            <input
              v-model="userSampleText"
              type="text"
              class="flex-1 border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 focus:border-purple-500 dark:bg-neutral-900 dark:text-neutral-200"
            >
            <button
              :class="[
                'flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold text-white transition-all active:scale-95 shadow-md shrink-0 cursor-pointer',
                isPlayingUser ? 'bg-amber-500 shadow-amber-500/20' : 'bg-purple-600 shadow-purple-500/20 hover:bg-purple-700',
              ]"
              @click="togglePreview('user')"
            >
              <div :class="isPlayingUser ? 'i-solar:pause-bold' : 'i-solar:play-bold'" class="h-3.5 w-3.5" />
              {{ isPlayingUser ? 'Playing...' : 'Play Preview' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- HuggingFace Token Required Modal -->
  <Teleport to="body">
    <div
      v-if="isHFTokenModalOpen"
      class="pointer-events-auto fixed inset-0 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      style="z-index: 999999;"
      @pointerdown.stop
      @mousedown.stop
      @touchstart.stop
      @click.stop.self="isHFTokenModalOpen = false"
    >
      <div
        class="max-w-sm w-full border border-neutral-200/80 rounded-3xl bg-white p-6 shadow-2xl dark:border-neutral-800/80 dark:bg-neutral-900"
        @pointerdown.stop
        @mousedown.stop
        @touchstart.stop
        @click.stop
      >
        <!-- Icon + Title -->
        <div class="mb-4 flex items-center gap-3">
          <div class="size-12 flex shrink-0 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500 dark:bg-amber-500/25">
            <div class="i-solar:key-bold-duotone size-6.5" />
          </div>
          <div>
            <h3 class="text-base text-neutral-900 font-bold dark:text-white">
              HuggingFace Token Required
            </h3>
            <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              This voice is behind a gated model
            </p>
          </div>
        </div>

        <!-- Body -->
        <p class="mb-5 text-sm text-neutral-600 leading-relaxed dark:text-neutral-300">
          The voice you selected (<span class="text-neutral-800 font-semibold dark:text-neutral-100">{{ selectedVoice }}</span>) is hosted on a gated HuggingFace repository.
          To use it, you need a free HuggingFace account, accept the model gate, and paste your access token in the provider settings.
        </p>

        <!-- Steps -->
        <ol class="mb-5 text-xs text-neutral-500 space-y-2 dark:text-neutral-400">
          <li class="flex items-start gap-2">
            <span class="mt-0.5 size-4 flex shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-[10px] text-amber-600 font-bold dark:text-amber-400">1</span>
            Create a free account at <span class="text-neutral-700 font-semibold dark:text-neutral-200">huggingface.co</span>
          </li>
          <li class="flex items-start gap-2">
            <span class="mt-0.5 size-4 flex shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-[10px] text-amber-600 font-bold dark:text-amber-400">2</span>
            Accept the gate at <span class="text-neutral-700 font-semibold dark:text-neutral-200">kyutai/pocket-tts</span>
          </li>
          <li class="flex items-start gap-2">
            <span class="mt-0.5 size-4 flex shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-[10px] text-amber-600 font-bold dark:text-amber-400">3</span>
            Generate a <span class="text-neutral-700 font-semibold dark:text-neutral-200">Read</span> access token and paste it in Settings
          </li>
        </ol>

        <!-- Actions -->
        <div class="flex gap-2">
          <button
            type="button"
            class="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-amber-500 py-2.5 text-xs text-white font-semibold shadow-amber-500/25 shadow-md transition active:scale-95 hover:bg-amber-600"
            @pointerdown.stop
            @click.stop="openHFTokenPage"
          >
            <div class="i-solar:key-bold-duotone size-3.5" />
            Get HF Token
          </button>
          <button
            type="button"
            class="flex-1 cursor-pointer rounded-2xl bg-neutral-100 py-2.5 text-xs text-neutral-600 font-semibold transition active:scale-98 dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
            @pointerdown.stop
            @click.stop="isHFTokenModalOpen = false"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
