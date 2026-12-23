<script setup lang="ts">
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ChatProvider } from '@xsai-ext/providers/utils'

import type { ProviderMetadata } from '../../../../../../stores/providers'

import { Capacitor } from '@capacitor/core'
import { errorMessageFrom } from '@moeru/std'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { isApplePlatform, isStageTamagotchi, isStageWeb } from '@proj-airi/stage-shared'
import { detectWebGPU } from '@proj-airi/stage-shared/webgpu'
import { Button } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import CloudflareConnectDialog from '../../../cloudflare/CloudflareConnectDialog.vue'

import { NativeAI } from '../../../../../../libs/native-ai'
import { connectedAccountProvider, getConnectedAccountSource } from '../../../../../../libs/providers/connected-account'
import { useAiriCardStore } from '../../../../../../stores/modules/airi-card'
import { useProvidersStore } from '../../../../../../stores/providers'
import { getProviderDefinition } from '../../../../../../stores/providers/catalog'
import { providerDeclaring, providerProvides } from '../../../../../../stores/providers/derived'
import { BrainModelPicker } from '../../../../chat'
import { getOnboardingCardData } from '../../card-data'
import { resolvePersona } from '../composables/useStarterCardCommit'
import { getGenerateTextReasoning, getGenerateTextReasoningTokens } from '../generate-text-reasoning'
import { useOnboardingV3Draft } from '../stores/useOnboardingV3Draft'

const props = defineProps<{
  onNext: () => void
  onPrevious: () => void
}>()

const emit = defineEmits<{
  (e: 'verified'): void
}>()

const { t } = useI18n()

// --- Stores & Draft ---
const providersStore = useProvidersStore()

const draft = useOnboardingV3Draft()

const selectedProviderId = ref(draft.state.llmProvider ?? '')
const selectedModelId = ref(draft.state.llmModel ?? '')

const isConnectModalOpen = ref(false)
const activeTab = ref<'free' | 'local' | 'custom'>('free')

// The provider the app can configure from an account it already holds. Its definition
// declares the service; nothing here names which vendor that is.
const accountProviderId = computed(() => connectedAccountProvider())
const accountSource = computed(() => {
  const providerId = accountProviderId.value
  return providerId
    ? getConnectedAccountSource(providerId)
    : null
})
const isAccountConnected = computed(() => accountSource.value?.isConnected() ?? false)

/** The models a provider declares for the mind, offered before it lists its own. */
function declaredModels(providerId: string) {
  return getProviderDefinition(providerId)?.taskModels?.consciousness ?? []
}

/**
 * The providers that run on this device: one the app loads itself (`engine`), or one the
 * platform bridge downloads and holds (`nativeModelDownload`). Both declare which they are.
 */

/** The providers a first run can use without a key: free ones, or one tied to an account. */
const freeProviders = computed(() =>
  (providersStore.allChatProvidersMetadata || []).filter(provider =>
    provider.requiresCredentials === false || provider.id === accountProviderId.value,
  ),
)

function selectFreeModel(providerId: string, modelId: string) {
  selectedProviderId.value = providerId
  selectedModelId.value = modelId
  providersStore.markProviderAdded(providerId)

  // A provider configured from an account takes that account's credentials.
  const source = getConnectedAccountSource(providerId)
  if (source) {
    providersStore.providers[providerId] = {
      ...providersStore.providers[providerId],
      ...source.credentials(),
    }
    if (source.isConnected())
      void providersStore.validateProvider(providerId).catch(() => {})
  }
  recordDraft()
}

function handleAccountConnected() {
  isConnectModalOpen.value = false
  const providerId = accountProviderId.value
  if (!providerId || !accountSource.value?.isConnected())
    return
  selectFreeModel(providerId, selectedModelId.value || declaredModels(providerId)[0]?.id || '')
}

// Keep the stored config in sync if the account authenticates while this step is open.
watch(isAccountConnected, (connected) => {
  const providerId = accountProviderId.value
  if (!connected || !providerId || selectedProviderId.value !== providerId)
    return
  providersStore.providers[providerId] = {
    ...providersStore.providers[providerId],
    ...accountSource.value!.credentials(),
  }
  providersStore.markProviderAdded(providerId)
  recordDraft()
})

const { allChatProvidersMetadata, configuredChatProvidersMetadata } = storeToRefs(providersStore)

// Platform detection: iOS runs Apple Core AI (ANE/CoreML), Desktop/Web runs WebLLM (WebGPU), Android runs Cloud API
const isIOSNative = computed(() => isApplePlatform() || NativeAI.isNative())
const isAndroidNative = computed(() => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android')
const isWebLlmPlatform = computed(() => (isStageTamagotchi() || (isStageWeb() && !isApplePlatform())) && !isAndroidNative.value)

// Cloud model list is id-keyed and queries live providerRuntimeState
const providerModels = computed(() => {
  if (!selectedProviderId.value)
    return []
  return providersStore.getModelsForProvider(selectedProviderId.value)
})

const isLoadingActiveProviderModels = computed(() => providersStore.isLoadingModels[selectedProviderId.value] || false)

// --- Hardware Detection (an on-device engine needs WebGPU) ---
const webgpuSupported = ref(false)
const fp16Supported = ref(true)

onMounted(async () => {
  const selected = selectedProviderId.value
  if (!selected) {
    activeTab.value = 'free'
  }
  else if (getProviderDefinition(selected)?.engine) {
    activeTab.value = 'local'
  }
  else if (freeProviders.value.some(provider => provider.id === selected)) {
    activeTab.value = 'free'
  }
  else {
    activeTab.value = 'custom'
  }

  // Nothing is selected here: the tabs show what is available and the user picks.
  if (isIOSNative.value) {
    await checkCoreAiResident()
  }
  else if (isWebLlmPlatform.value) {
    const caps = await detectWebGPU().catch(() => null)
    webgpuSupported.value = caps ? caps.supported : false
    fp16Supported.value = caps ? caps.fp16Supported : false
    await checkModelResident()
  }
})

// --- Apple Core AI (iOS Native) State ---
type CoreAiDownloadState = 'idle' | 'downloading' | 'ready' | 'error'
const coreAiState = ref<CoreAiDownloadState>('idle')
const coreAiProgress = ref(0)
const coreAiSpeedMBs = ref(0)
const coreAiStatusText = ref('')
const coreAiErrorMessage = ref('')

/** A provider whose weights the platform bridge downloads and holds itself. */
const nativeDownloadProviderId = computed(() => providerDeclaring(PROVIDER_SERVICES.nativeModelDownload))
const isNativeDownloadSelected = computed(() =>
  providerProvides(selectedProviderId.value, PROVIDER_SERVICES.nativeModelDownload),
)

/** The provider the local tab is currently showing, for its labels. */
const localProviderLabel = computed(() => {
  const metadata = providersStore.getProviderMetadata(selectedProviderId.value)
  return metadata?.localizedName || metadata?.name || ''
})

/** The models the selected on-device provider declares. */
const localModels = computed(() => declaredModels(selectedProviderId.value))

async function checkCoreAiResident() {
  if (!isIOSNative.value)
    return
  const providerId = selectedProviderId.value
  if (!providerId || !isNativeDownloadSelected.value) {
    coreAiState.value = 'idle'
    coreAiProgress.value = 0
    return
  }
  try {
    const isCached = await NativeAI.isModelCached(declaredModels(providerId)[0]?.id || '')
    if (isCached) {
      coreAiState.value = 'ready'
      coreAiProgress.value = 100
    }
    else {
      coreAiState.value = 'idle'
      coreAiProgress.value = 0
    }
  }
  catch {
    coreAiState.value = 'idle'
  }
}

function selectLocalModel(providerId: string, modelId: string) {
  selectedProviderId.value = providerId
  selectedModelId.value = modelId
  recordDraft()
  if (isNativeDownloadSelected.value)
    void checkCoreAiResident()
  else
    void checkModelResident()
}

async function startCoreAiDownload() {
  const providerId = selectedProviderId.value
  const modelId = providerId
    ? (declaredModels(providerId)[0]?.id || '')
    : ''
  if (!providerId || !modelId)
    return

  coreAiState.value = 'downloading'
  coreAiProgress.value = 0
  coreAiStatusText.value = 'Preparing the on-device model…'
  coreAiErrorMessage.value = ''
  try {
    await NativeAI.downloadModel(
      {
        modelId,
        repo: modelId,
      },
      (p) => {
        coreAiProgress.value = p.percentage || 0
        coreAiSpeedMBs.value = p.speedMBs || 0
        if (p.percentage >= 99 && !p.isCompleted) {
          coreAiStatusText.value = 'Compiling the model for this device (takes ~60–90s on first run)…'
        }
        else {
          coreAiStatusText.value = p.speedMBs
            ? `Downloading model weights (${p.speedMBs.toFixed(1)} MB/s)…`
            : 'Downloading & compiling on-device model…'
        }
        if (p.isCompleted) {
          coreAiState.value = 'ready'
          coreAiProgress.value = 100
          toast.success('On-device model ready!')
        }
      },
    )
  }
  catch (err: unknown) {
    coreAiState.value = 'error'
    coreAiErrorMessage.value = errorMessageFrom(err) ?? String(err)
    toast.error(`Model download failed: ${coreAiErrorMessage.value}`)
  }
}

// --- On-device engine download (Desktop/Web) ---
type DownloadState = 'idle' | 'downloading' | 'ready' | 'error'
const downloadState = ref<DownloadState>('idle')
const downloadProgress = ref(0)
const downloadStatusText = ref('')
const downloadAbort = ref<AbortController>()
const selectedLlmModel = ref<string>(draft.state.llmModel || '')

/** A provider that runs on a resident engine, which the app loads itself. */
const isEngineSelected = computed(() => Boolean(getProviderDefinition(selectedProviderId.value)?.engine))

async function checkModelResident() {
  const engineId = getProviderDefinition(selectedProviderId.value)?.engine
  if (!engineId)
    return
  try {
    const { resolveEngine } = await import('../../../../../../libs/inference')
    const engine = await resolveEngine(engineId) as Awaited<ReturnType<typeof resolveEngine>> & { loaded?: { model?: string } }
    if (engine.state === 'ready' && engine.loaded?.model === selectedLlmModel.value) {
      downloadState.value = 'ready'
      downloadProgress.value = 100
    }
    else {
      downloadState.value = 'idle'
      downloadProgress.value = 0
    }
  }
  catch {
    downloadState.value = 'idle'
  }
}

function cancelWebLlmDownload() {
  downloadAbort.value?.abort()
  downloadState.value = 'idle'
  downloadProgress.value = 0
}

const downloadErrorMessage = ref('')

async function startEngineDownload() {
  const engineId = getProviderDefinition(selectedProviderId.value)?.engine
  if (!engineId)
    return

  downloadAbort.value?.abort()
  const controller = new AbortController()
  downloadAbort.value = controller
  downloadState.value = 'downloading'
  downloadProgress.value = 0
  downloadStatusText.value = 'Preparing model…'
  downloadErrorMessage.value = ''
  try {
    const { activateEngine } = await import('../../../../../../libs/inference')

    await activateEngine(engineId, {
      profileId: DEFAULT_PROVIDER_PROFILE_ID,
      model: selectedLlmModel.value,
      signal: controller.signal,
      onProgress: (p: ProgressPayload) => {
        const percent = typeof p?.percent === 'number' && p.percent >= 0
          ? p.percent
          : (p && p.loaded && p.total
              ? (p.loaded / p.total) * 100
              : 0)
        downloadProgress.value = Math.min(100, Math.max(0, percent))
        const legacyStatus = 'status' in p && typeof p.status === 'string' ? p.status : ''
        downloadStatusText.value = legacyStatus || p.file || 'Downloading weight shards…'
      },
    })
    if (!controller.signal.aborted) {
      downloadState.value = 'ready'
      downloadProgress.value = 100
      toast.success('On-device brain ready!')
    }
  }
  catch (err) {
    if (!controller.signal.aborted) {
      downloadState.value = 'error'
      const msg = err instanceof Error
        ? `${err.name}: ${err.message}`
        : String(err)
      downloadErrorMessage.value = msg
      console.error('[V3 Consciousness] WebLLM download failed:', msg, err)
    }
  }
}

// --- The download controls every on-device provider shares ---
const activeDownloadState = computed(() => isNativeDownloadSelected.value ? coreAiState.value : downloadState.value)

/** Start the download the selected provider needs: the bridge's, or the engine's. */
async function startDownload() {
  if (isNativeDownloadSelected.value) {
    await startCoreAiDownload()
    return
  }
  await startEngineDownload()
}

// --- Provider Selection & Inline Configuration State ---
const apiKeyInput = ref('')
const baseUrlInput = ref('')
const showApiKey = ref(false)
const showBaseUrl = ref(false)
const isSavingConfig = ref(false)

const selectedChatProvider = computed<ProviderMetadata | null>(() => {
  // A provider the app drives itself (an on-device engine or the platform bridge) has no
  // key to enter, so it reads as "no provider to configure".
  if (isEngineSelected.value || isNativeDownloadSelected.value)
    return null
  return allChatProvidersMetadata.value.find(p => p.id === selectedProviderId.value) || null
})

const isProviderConfigured = computed(() => {
  if (!selectedChatProvider.value)
    return false
  if (selectedChatProvider.value.requiresCredentials === false)
    return true
  return configuredChatProvidersMetadata.value.some(p => p.id === selectedChatProvider.value!.id)
})

const inlineConfigProvider = computed(() => {
  if (!selectedChatProvider.value)
    return null
  if (selectedChatProvider.value.requiresCredentials === false)
    return null
  return isProviderConfigured.value ? null : selectedChatProvider.value
})

const actionTargetRef = ref<HTMLElement | null>(null)

function scrollToTarget() {
  nextTick(() => {
    setTimeout(() => {
      actionTargetRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 100)
  })
}

function getApiKeyPlaceholder(providerId: string): string {
  // The definition names the form the key takes; the app does not keep a per-vendor map.
  const spec = getProviderDefinition(providerId)?.fields as Record<string, { placeholder?: string }> | undefined
  return spec?.apiKey?.placeholder || 'Enter API Key'
}

// --- Live Connection Test & Dialogue Simulator ---
type ProbeState = 'idle' | 'connecting' | 'inferencing' | 'verified' | 'error'
const probeState = ref<ProbeState>('idle')
const probeResponseMessage = ref('')
const probeErrorMessage = ref('')

function onSelectProvider(provider: ProviderMetadata) {
  selectedProviderId.value = provider.id
  selectedModelId.value = ''
  probeState.value = 'idle'
  probeErrorMessage.value = ''
  probeResponseMessage.value = ''

  const storedConfig = providersStore.providers[provider.id]
  apiKeyInput.value = typeof storedConfig?.apiKey === 'string' ? storedConfig.apiKey : ''
  const defaultOpts = provider.defaultOptions?.() || {}
  const storedBaseUrl = typeof storedConfig?.baseUrl === 'string' ? storedConfig.baseUrl : ''
  baseUrlInput.value = storedBaseUrl || (typeof defaultOpts.baseUrl === 'string' ? defaultOpts.baseUrl : '')
  recordDraft()

  // A provider the app loads itself starts its download; a bridged one asks the platform.
  if (isEngineSelected.value) {
    if (downloadState.value === 'idle' && webgpuSupported.value)
      void startEngineDownload()
    return
  }

  if (isNativeDownloadSelected.value) {
    selectLocalModel(provider.id, declaredModels(provider.id)[0]?.id || '')
    if (coreAiState.value === 'idle')
      void startCoreAiDownload()
    return
  }

  // Zero-credential or pre-configured providers query live models immediately
  if (provider.requiresCredentials === false || isProviderConfigured.value) {
    if (provider.requiresCredentials === false) {
      providersStore.markProviderAdded(provider.id)
    }
    void fetchLiveModels()
  }

  scrollToTarget()
}

async function fetchLiveModels() {
  if (!selectedProviderId.value)
    return

  try {
    const models = await providersStore.fetchModelsForProvider(selectedProviderId.value)
    if (models && models.length > 0 && !selectedModelId.value) {
      selectedModelId.value = models[0].id
      recordDraft()
    }
  }
  catch (err: unknown) {
    console.warn('[V3 Consciousness] fetchModelsForProvider failed:', err)
  }
}

async function saveAndConnectInline() {
  if (!selectedProviderId.value || !apiKeyInput.value.trim())
    return

  isSavingConfig.value = true
  try {
    const configToSave: Record<string, unknown> = {
      apiKey: apiKeyInput.value.trim(),
    }
    if (baseUrlInput.value.trim()) {
      configToSave.baseUrl = baseUrlInput.value.trim()
    }

    providersStore.providers[selectedProviderId.value] = {
      ...providersStore.providers[selectedProviderId.value],
      ...configToSave,
    }
    providersStore.markProviderAdded(selectedProviderId.value)

    await fetchLiveModels()
    toast.success(`${selectedChatProvider.value?.name || 'Provider'} connected!`)
    scrollToTarget()
  }
  catch (err: unknown) {
    console.error('[V3 Consciousness Save Credentials Error]:', err)
    toast.error(errorMessageFrom(err) ?? 'Failed to connect provider')
  }
  finally {
    isSavingConfig.value = false
  }
}

function handleCancelConfig() {
  selectedProviderId.value = ''
  selectedModelId.value = ''
  apiKeyInput.value = ''
  baseUrlInput.value = ''
  probeState.value = 'idle'
  recordDraft()
}

function onSelectModelFromDropdown(e: Event) {
  const target = e.target as HTMLSelectElement
  if (target && target.value) {
    selectedModelId.value = target.value
    probeState.value = 'idle'
    recordDraft()
  }
}

// --- Character Persona Context for Realistic Dialogue Simulation ---
const cardStore = useAiriCardStore()
const { activeCard } = storeToRefs(cardStore)

const userName = computed(() => draft.state.userName?.trim() || 'Richy')
const resolvedPersona = computed(() => resolvePersona(draft.state, userName.value))
const characterName = computed(() => draft.state.companionName || resolvedPersona.value.name || activeCard.value?.name || 'Airi')

const characterPersonaContext = computed(() => {
  const p = resolvedPersona.value
  const name = characterName.value
  const cardBundle = getOnboardingCardData(draft.state.customCharacterCardBundle)
  const desc = p.description
    || cardBundle?.description
    || (draft.state.customCharacterTags?.length
      ? `Tags: ${draft.state.customCharacterTags.join(', ')}`
      : '')
  const personality = p.personality
    || cardBundle?.personality
  const scenario = p.scenario
    || draft.state.customCharacterProposal?.scenario
    || cardBundle?.scenario

  const parts: string[] = [`You are ${name}. Respond in-character concisely (1-2 sentences).`]

  if (desc) {
    parts.push(`[APPEARANCE & VISUAL IDENTITY]:\n${desc}`)
  }
  if (personality) {
    parts.push(`[PERSONALITY & TRAITS]:\n${personality}`)
  }
  if (scenario) {
    parts.push(`[CHARACTER LORE & SCENARIO]:\n${scenario}`)
  }

  return parts.join('\n\n')
})

const probeBenchmarkMs = ref<number | null>(draft.state.brainBenchmark?.latencyMs ?? null)
const probeTokens = ref<number | null>(null)
const probeSentences = ref<number | null>(null)
const probeHasReasoning = ref<boolean>(draft.state.brainBenchmark?.hasReasoning ?? false)
const testSimulationPrompt = ref('Say hello and introduce yourself!')

async function testBrainConnection() {
  if (probeState.value === 'connecting' || probeState.value === 'inferencing' || !selectedProviderId.value || !selectedModelId.value.trim())
    return

  probeState.value = 'connecting'
  probeErrorMessage.value = ''
  probeResponseMessage.value = ''
  probeBenchmarkMs.value = null
  probeTokens.value = null
  probeSentences.value = null

  try {
    const providerInstance = await providersStore.getProviderInstance<ChatProvider>(selectedProviderId.value)
    if (!providerInstance || typeof providerInstance.chat !== 'function') {
      throw new Error(`Provider "${selectedProviderId.value}" does not expose chat completions. Check credentials.`)
    }

    probeState.value = 'inferencing'
    const startTime = performance.now()

    const { generateText } = await import('@xsai/generate-text')
    const userPromptText = testSimulationPrompt.value.trim() || 'Say hello and introduce yourself!'
    const result = await generateText({
      ...providerInstance.chat(selectedModelId.value.trim()),
      messages: [
        { role: 'system', content: characterPersonaContext.value },
        { role: 'user', content: userPromptText },
      ],
    })
    const elapsedMs = Math.round(performance.now() - startTime)
    probeBenchmarkMs.value = elapsedMs

    const rawReasoning = getGenerateTextReasoning(result)
    const reasoningTokens = getGenerateTextReasoningTokens(result)
    const textHasThinkTag = result.text
      ? result.text.includes('<think>')
      : false
    const modelLower = selectedModelId.value.trim().toLowerCase()
    const isKnownReasoning = /r1|qwq|o1|o3|o4|reason|thinking|kimi-k1\.5/i.test(modelLower)
    const isReasoning = !!rawReasoning || reasoningTokens > 0 || textHasThinkTag || isKnownReasoning
    probeHasReasoning.value = isReasoning

    if (result && result.text) {
      const clean = result.text.trim()
      probeState.value = 'verified'
      probeResponseMessage.value = clean

      const words = clean.split(/\s+/).filter(Boolean).length
      probeTokens.value = Math.round(clean.length / 3.8) || words
      const sentences = clean.split(/[.!?]+/).filter((s: string) => s.trim().length > 0).length
      probeSentences.value = sentences

      draft.setBrainBenchmark({
        latencyMs: elapsedMs,
        hasReasoning: isReasoning,
        reasoningSnippet: rawReasoning
          ? String(rawReasoning).slice(0, 120)
          : undefined,
        testedModel: selectedModelId.value.trim(),
        testedAt: Date.now(),
      })

      // Auto-calibrate pacingPreset based on measured latency and reasoning
      const recommendedPreset = isReasoning || elapsedMs > 2500
        ? 'deep'
        : elapsedMs < 800
          ? 'snappy'
          : 'balanced'
      draft.setThinking({ pacingPreset: recommendedPreset })

      toast.success(`Brain connection verified! (${elapsedMs}ms TTFT · ${isReasoning ? 'Reasoning Model' : 'Standard Model'})`)
      emit('verified')
    }
    else {
      throw new Error('Empty response received from LLM.')
    }
  }
  catch (err: unknown) {
    console.error('[V3 Consciousness] Probe failed:', err)
    probeState.value = 'error'
    probeErrorMessage.value = errorMessageFrom(err) ?? 'Connection test failed. Check API key, model ID, and network.'
    toast.error(probeErrorMessage.value)
  }
}

// Record choice into V3 draft
function recordDraft() {
  draft.setConsciousness({
    provider: selectedProviderId.value || undefined,
    model: selectedModelId.value?.trim() || undefined,
  })
}

watch(selectedModelId, (val) => {
  if (val) {
    if (probeState.value === 'error')
      probeState.value = 'idle'
  }
  recordDraft()
})

const verified = computed(() => {
  // An on-device provider is ready once its weights are; a remote one once the probe passes.
  if (isNativeDownloadSelected.value) {
    return activeDownloadState.value === 'ready'
  }
  if (isEngineSelected.value) {
    return downloadState.value === 'ready'
  }
  return probeState.value === 'verified' || (!!selectedProviderId.value && !!selectedModelId.value.trim())
})

const showSkipWarning = ref(false)

function handleNextClick() {
  if (verified.value) {
    props.onNext()
  }
}

function handleSkipClick() {
  if (verified.value) {
    props.onNext()
  }
  else {
    showSkipWarning.value = true
  }
}

function confirmSkipAnyway() {
  showSkipWarning.value = false
  props.onNext()
}

onBeforeUnmount(() => {
  downloadAbort.value?.abort()
  recordDraft()
})
</script>

<template>
  <div :class="['w-full max-w-4xl mx-auto h-full flex flex-col justify-between select-none animate-fadeIn']">
    <!-- Scrollable Content Body -->
    <div :class="['flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-4']">
      <!-- Step Subtitle & Header -->
      <div :class="['flex items-center justify-between text-xs text-neutral-400 font-medium']">
        <span>{{ t('onboarding.steps.consciousness.label') }}</span>
        <span>{{ t('onboarding.steps.consciousness.subtitle') }}</span>
      </div>

      <div class="flex-shrink-0">
        <h2 class="text-xl text-neutral-800 font-bold md:text-2xl dark:text-neutral-100">
          {{ t('onboarding.steps.consciousness.title') }}
        </h2>
        <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('onboarding.steps.consciousness.description') }}
        </p>
      </div>

      <!-- Blue Companion Alert Bubble -->
      <div :class="['flex items-center gap-3 p-3.5 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-700 dark:text-sky-300 text-xs backdrop-blur-md']">
        <div :class="['h-8 w-8 rounded-xl bg-sky-500 text-white flex items-center justify-center flex-shrink-0 shadow-sm shadow-sky-500/30']">
          <div :class="['i-solar:chat-round-dots-bold text-base']" />
        </div>
        <p :class="['leading-relaxed font-medium']">
          {{ isIOSNative
            ? 'Pick an AI brain for your companion. Run 100% offline with Apple Neural Engine (ANE) or connect your preferred cloud API (OpenRouter, Gemini, OpenAI, Claude)!'
            : (isAndroidNative
              ? 'Pick an AI brain for your companion. Connect a free provider or configure your preferred cloud API (OpenRouter, Gemini, OpenAI, Claude)!'
              : 'Pick an AI brain for your companion. Connect a free provider, configure your preferred cloud API (OpenRouter, Gemini, OpenAI, Claude), or run local WebLLM on WebGPU!') }}
        </p>
      </div>

      <!-- Quick-Pick for Configured Brains (Top Option) -->
      <div
        v-if="configuredChatProvidersMetadata.length > 0 || selectedProviderId"
        class="flex flex-col gap-2.5 border border-purple-500/30 rounded-xl bg-purple-500/10 p-3.5 backdrop-blur-md"
      >
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <div class="i-solar:stars-line-bold-duotone h-4.5 w-4.5 text-purple-500" />
            <span class="text-xs text-purple-800 font-bold tracking-wide uppercase dark:text-purple-300">Quick Pick: Configured LLM Brains</span>
          </div>
          <span class="rounded-full bg-purple-500/20 px-2 py-0.5 text-[10px] text-purple-700 font-bold dark:text-purple-300">1-CLICK SELECTION</span>
        </div>
        <BrainModelPicker
          v-model:provider="selectedProviderId"
          v-model:model="selectedModelId"
          variant="button"
          title="Select Consciousness LLM"
          side="bottom"
          class="w-full"
        />
      </div>

      <!-- 3-Tier Brain Selector Tabs -->
      <div class="flex items-center gap-1 rounded-xl bg-neutral-200/50 p-1 backdrop-blur-md dark:bg-neutral-800/50">
        <button
          type="button"
          :class="[
            'flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer',
            activeTab === 'free'
              ? 'bg-white text-primary-600 shadow-sm dark:bg-neutral-900 dark:text-primary-400'
              : 'text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200',
          ]"
          @click="activeTab = 'free'"
        >
          <div class="i-solar:cloud-bold-duotone h-4 w-4" />
          <span>Free Cloud AI</span>
          <span class="rounded-full bg-amber-500/10 px-1.5 py-0.2 text-[9px] text-amber-600 font-bold hidden sm:inline-block dark:text-amber-400">Zero Setup</span>
        </button>

        <button
          type="button"
          :class="[
            'flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer',
            activeTab === 'local'
              ? 'bg-white text-primary-600 shadow-sm dark:bg-neutral-900 dark:text-primary-400'
              : 'text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200',
          ]"
          @click="activeTab = 'local'"
        >
          <div class="i-solar:cpu-bolt-bold-duotone h-4 w-4" />
          <span>Local On-Device</span>
          <span class="rounded-full bg-emerald-500/10 px-1.5 py-0.2 text-[9px] text-emerald-600 font-bold hidden sm:inline-block dark:text-emerald-400">Offline</span>
        </button>

        <button
          type="button"
          :class="[
            'flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer',
            activeTab === 'custom'
              ? 'bg-white text-primary-600 shadow-sm dark:bg-neutral-900 dark:text-primary-400'
              : 'text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200',
          ]"
          @click="activeTab = 'custom'"
        >
          <div class="i-solar:key-minimalistic-square-bold-duotone h-4 w-4" />
          <span>Custom API Key</span>
        </button>
      </div>

      <!-- TAB 1: FREE CLOUD AI (Zero Setup / Recommended) -->
      <div v-if="activeTab === 'free'" class="flex flex-col gap-4">
        <!-- Providers a first run can use without a key, straight from the catalogue. -->
        <div
          v-for="provider in freeProviders"
          :key="provider.id"
          class="flex flex-col gap-3 border border-neutral-200/60 rounded-xl bg-white/40 p-4 backdrop-blur-md dark:border-neutral-800/80 dark:bg-neutral-900/40"
        >
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <div :class="[provider.icon || 'i-solar:cloud-bold-duotone', 'h-4.5 w-4.5']" />
              <span class="text-xs text-neutral-700 font-bold tracking-wider uppercase dark:text-neutral-300">{{ provider.localizedName || provider.name }}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <template v-if="provider.id === accountProviderId">
                <span v-if="isAccountConnected" class="flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-600 font-bold dark:text-emerald-400">
                  <span class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Connected
                </span>
                <span v-else class="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-600 font-bold dark:text-amber-400">
                  Connect your account
                </span>
              </template>
              <span v-else class="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-600 font-bold dark:text-emerald-400">
                Free
              </span>
            </div>
          </div>

          <template v-if="provider.id !== accountProviderId || isAccountConnected">
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                v-for="model in declaredModels(provider.id)"
                :key="model.id"
                type="button"
                :class="[
                  'relative flex items-start gap-3 border-2 rounded-xl p-3 text-left transition-all duration-200 cursor-pointer',
                  selectedProviderId === provider.id && selectedModelId === model.id
                    ? 'border-primary-500 bg-primary-500/5 shadow-md shadow-primary-500/10 dark:border-primary-400'
                    : 'border-neutral-200/60 bg-white/50 dark:border-neutral-800/80 dark:bg-neutral-900/50 hover:border-primary-500/40',
                ]"
                @click="selectFreeModel(provider.id, model.id)"
              >
                <div class="min-w-0 flex-1">
                  <span class="truncate text-xs text-neutral-800 font-bold dark:text-neutral-100">{{ model.name }}</span>
                  <p class="line-clamp-2 mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                    {{ model.description }}
                  </p>
                </div>
              </button>
            </div>

            <div v-if="provider.id === accountProviderId" class="flex items-center justify-between pt-1 text-[11px] text-neutral-400">
              <span class="truncate">Account: <span class="text-neutral-600 font-mono dark:text-neutral-300">{{ accountSource?.credentials().accountId }}</span></span>
              <button
                type="button"
                class="cursor-pointer text-primary-500 hover:underline"
                @click="isConnectModalOpen = true"
              >
                Switch Account
              </button>
            </div>
          </template>

          <template v-else>
            <div class="flex flex-col gap-3 border border-amber-500/20 rounded-xl bg-amber-500/5 p-3.5">
              <p class="text-xs text-neutral-600 leading-relaxed dark:text-neutral-300">
                Connect the account this provider runs on to use it without pasting a key.
              </p>
              <div class="flex items-center gap-2">
                <Button
                  variant="primary"
                  class="h-[34px] flex cursor-pointer items-center gap-1.5 px-4 text-xs font-medium"
                  @click="isConnectModalOpen = true"
                >
                  <div class="i-solar:user-circle-bold-duotone text-sm" />
                  <span>Connect account</span>
                </Button>
              </div>
            </div>
          </template>
        </div>

        <!-- Free AI Hub Notice Banner -->
        <div class="flex items-center justify-between gap-3 border border-neutral-200/50 rounded-xl bg-neutral-100/70 p-3.5 text-xs dark:border-neutral-700/50 dark:bg-neutral-800/50">
          <div class="min-w-0 flex items-center gap-2.5">
            <div class="i-solar:stars-line-bold-duotone h-4.5 w-4.5 flex-shrink-0 text-amber-500" />
            <span class="truncate text-neutral-600 dark:text-neutral-300">
              Want more free models? Explore <strong>370+ free endpoints</strong> in the Free AI Hub.
            </span>
          </div>
          <span class="flex-shrink-0 text-[11px] text-neutral-400">
            Available in Settings
          </span>
        </div>
      </div>

      <!-- TAB 2: LOCAL ON-DEVICE (Offline) -->
      <div v-if="activeTab === 'local'" class="flex flex-col gap-4">
        <!-- Apple Core AI Local Engine (iOS Native) -->
        <div
          v-if="isIOSNative && nativeDownloadProviderId"
          :class="['p-4 rounded-xl', 'bg-white/40 dark:bg-neutral-900/40', 'border border-neutral-200/60 dark:border-neutral-800/80', 'backdrop-blur-md', 'flex flex-col gap-3']"
        >
          <div class="flex items-center gap-2">
            <div class="i-solar:cpu-bolt-bold-duotone h-4 w-4 text-primary-500" />
            <span class="text-xs text-neutral-500 font-bold tracking-wider uppercase dark:text-neutral-400">{{ providersStore.getProviderMetadata(nativeDownloadProviderId)?.localizedName || providersStore.getProviderMetadata(nativeDownloadProviderId)?.name }}</span>
            <span class="ml-auto rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-600 font-bold dark:text-emerald-400">ACCELERATED · 100% OFFLINE</span>
          </div>

          <div class="grid grid-cols-1 gap-2">
            <button
              type="button"
              :class="[
                'relative flex items-center gap-3 border-2 rounded-xl p-3.5 text-left transition-all duration-300 cursor-pointer',
                isNativeDownloadSelected
                  ? 'border-primary-500 bg-primary-500/5 shadow-lg shadow-primary-500/10 dark:border-primary-400'
                  : 'border-neutral-200/60 bg-white/40 dark:border-neutral-800/80 dark:bg-neutral-900/40 hover:border-primary-500/50',
              ]"
              @click="selectLocalModel(nativeDownloadProviderId, declaredModels(nativeDownloadProviderId)[0]?.id || '')"
            >
              <div
                class="h-10 w-10 flex flex-shrink-0 items-center justify-center rounded-xl"
                :class="[isNativeDownloadSelected ? 'bg-primary-500/15' : 'bg-neutral-100 dark:bg-neutral-800']"
              >
                <div class="i-solar:cpu-bolt-bold-duotone h-6 w-6" :class="isNativeDownloadSelected ? 'text-primary-500' : 'text-neutral-500'" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-sm text-neutral-800 font-bold dark:text-neutral-100">{{ declaredModels(nativeDownloadProviderId)[0]?.name }}</span>
                  <span class="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-600 font-bold dark:text-amber-400">
                    ⭐ RECOMMENDED ON-DEVICE
                  </span>
                </div>
                <p class="mt-0.5 truncate text-xs text-neutral-500 dark:text-neutral-400">
                  {{ declaredModels(nativeDownloadProviderId)[0]?.description }}
                </p>
              </div>
            </button>
          </div>

          <!-- Core AI In-Context Download & Action Controls -->
          <div v-if="isNativeDownloadSelected" class="flex flex-col gap-2.5 border border-neutral-200/60 rounded-xl bg-white/40 p-3.5 backdrop-blur-md dark:border-neutral-800/80 dark:bg-neutral-900/40">
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0 flex-1 flex-col">
                <span class="truncate text-xs text-neutral-800 font-semibold dark:text-neutral-200">
                  Selected: Gemma 4 E2B IT (Speculative CoreML)
                </span>
                <span class="text-[11px] text-neutral-500 dark:text-neutral-400">
                  {{ coreAiState === 'ready' ? 'Model is compiled and ready to think on Apple Neural Engine.' : (coreAiState === 'downloading' ? 'Downloading CoreML weight bundle and compiling on device…' : 'Click to download and compile model on Apple Neural Engine.') }}
                </span>
              </div>

              <!-- Action buttons -->
              <div class="flex flex-shrink-0 items-center gap-2">
                <Button
                  v-if="coreAiState === 'idle'"
                  variant="primary"
                  class="h-[34px] flex cursor-pointer items-center gap-1.5 px-3.5 text-xs font-medium"
                  @click="startCoreAiDownload"
                >
                  <div class="i-solar:cloud-download-bold-duotone text-base" />
                  <span>Download & Compile</span>
                </Button>

                <div
                  v-else-if="coreAiState === 'ready'"
                  class="flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-600 font-bold dark:text-emerald-400"
                >
                  <div class="i-solar:check-circle-bold-duotone text-base" />
                  <span>Active & Ready</span>
                </div>

                <Button
                  v-else-if="coreAiState === 'error'"
                  variant="primary"
                  class="h-[34px] flex cursor-pointer items-center gap-1.5 px-3.5 text-xs font-medium"
                  @click="startCoreAiDownload"
                >
                  <div class="i-solar:restart-bold-duotone text-base" />
                  <span>Retry Download</span>
                </Button>
              </div>
            </div>

            <!-- Download progress bar -->
            <div v-if="coreAiState === 'downloading'" class="flex flex-col gap-1.5 pt-1">
              <div class="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span class="truncate">{{ coreAiStatusText }}</span>
                <span class="font-bold font-mono">{{ Math.floor(coreAiProgress) }}%</span>
              </div>
              <div class="h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700">
                <div class="h-full rounded-full from-primary-500 to-indigo-500 bg-gradient-to-r transition-all duration-150" :style="{ width: `${coreAiProgress}%` }" />
              </div>
            </div>

            <!-- Error message -->
            <div v-if="coreAiState === 'error' && coreAiErrorMessage" class="break-all text-[11px] text-red-600/80 dark:text-red-400/80">
              {{ coreAiErrorMessage }}
            </div>

            <!-- Warmup notice -->
            <div class="flex items-start gap-2.5 border border-amber-500/20 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-900 dark:border-amber-400/20 dark:bg-amber-500/10 dark:text-amber-200">
              <div class="i-solar:hourglass-line-bold-duotone mt-0.5 h-4 w-4 flex-shrink-0 text-amber-500" />
              <div class="min-w-0 flex-1 space-y-0.5">
                <span class="font-bold">First-Launch On-Device Warmup Notice</span>
                <p class="text-[11px] text-amber-800/90 leading-relaxed dark:text-amber-300/90">
                  When starting the companion for the first time, Apple Neural Engine takes <strong>~60–90 seconds</strong> to compile model graphs and warm up memory buffers. Please be patient while it initializes — all subsequent chat replies run near-instantaneously (~45+ tok/s)!
                </p>
              </div>
            </div>
          </div>
        </div>

        <!-- WebGPU warning when local engine unavailable (Desktop/Web only) -->
        <div
          v-if="isWebLlmPlatform && !webgpuSupported"
          class="flex flex-shrink-0 items-start gap-2 border border-amber-300/60 rounded-xl bg-amber-50/80 p-3 text-xs text-amber-800 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-300"
        >
          <div class="i-solar:danger-triangle-bold-duotone mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>WebGPU isn't available in this browser. Pick a free or cloud provider below (e.g. OpenRouter, Gemini, Pollinations, MiMo) to power your companion.</span>
        </div>

        <!-- WebGPU FP32 Universal notice when shader-f16 is missing (Desktop/Web only) -->
        <div
          v-else-if="isWebLlmPlatform && webgpuSupported && !fp16Supported"
          class="flex flex-shrink-0 items-start gap-2 border border-blue-400/40 rounded-xl bg-blue-50/80 p-3 text-xs text-blue-900 dark:border-blue-700/60 dark:bg-blue-900/20 dark:text-blue-200"
        >
          <div class="i-solar:info-circle-bold-duotone mt-0.5 h-4 w-4 flex-shrink-0 text-blue-500" />
          <span>Legacy GPU / 32-bit WebGPU mode active (no <code>shader-f16</code> support). Showing universal FP32 models compatible with your hardware.</span>
        </div>

        <!-- On-device engine (Desktop / Web only) -->
        <div
          v-if="isWebLlmPlatform"
          :class="['p-4 rounded-xl', 'bg-white/40 dark:bg-neutral-900/40', 'border border-neutral-200/60 dark:border-neutral-800/80', 'backdrop-blur-md', 'flex flex-col gap-3', !webgpuSupported ? 'opacity-60' : '']"
        >
          <div class="flex items-center gap-2">
            <div class="i-solar:cpu-bolt-bold-duotone h-4 w-4 text-primary-500" />
            <span class="text-xs text-neutral-500 font-bold tracking-wider uppercase dark:text-neutral-400">{{ localProviderLabel || 'On-device engine' }}</span>
            <span class="ml-auto rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-600 font-bold dark:text-emerald-400">OFFLINE · LOCAL</span>
          </div>

          <div class="grid grid-cols-1 gap-2">
            <button
              v-for="model in localModels"
              :key="model.id"
              type="button"
              :disabled="!webgpuSupported"
              :class="[
                'relative flex items-center gap-3 border-2 rounded-xl p-3.5 text-left transition-all duration-300 cursor-pointer',
                isEngineSelected && selectedLlmModel === model.id
                  ? 'border-primary-500 bg-primary-500/5 shadow-lg shadow-primary-500/10 dark:border-primary-400'
                  : 'border-neutral-200/60 bg-white/40 dark:border-neutral-800/80 dark:bg-neutral-900/40 hover:border-primary-500/50',
                !webgpuSupported ? 'cursor-not-allowed opacity-50' : '',
              ]"
              @click="selectLocalModel(selectedProviderId, model.id)"
            >
              <div
                class="h-10 w-10 flex flex-shrink-0 items-center justify-center rounded-xl"
                :class="[isEngineSelected && selectedLlmModel === model.id ? 'bg-primary-500/15' : 'bg-neutral-100 dark:bg-neutral-800']"
              >
                <div class="i-solar:cpu-bolt-bold-duotone h-6 w-6" :class="isEngineSelected && selectedLlmModel === model.id ? 'text-primary-500' : 'text-neutral-500'" />
              </div>
              <div class="min-w-0 flex-1">
                <span class="text-sm text-neutral-800 font-bold dark:text-neutral-100">{{ model.name }}</span>
                <p class="mt-0.5 truncate text-xs text-neutral-500 dark:text-neutral-400">
                  {{ model.description }}
                </p>
              </div>
            </button>
          </div>

          <!-- In-context download & action controls -->
          <div v-if="isEngineSelected" class="flex flex-col gap-2.5 border border-neutral-200/60 rounded-xl bg-white/40 p-3.5 backdrop-blur-md dark:border-neutral-800/80 dark:bg-neutral-900/40">
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0 flex flex-1 flex-col">
                <span class="truncate text-xs text-neutral-800 font-semibold dark:text-neutral-200">
                  Selected: {{ localProviderLabel }}
                </span>
                <span class="text-[11px] text-neutral-500 dark:text-neutral-400">
                  {{ downloadState === 'ready' ? 'Model is downloaded and ready to think.' : (downloadState === 'downloading' ? 'Downloading model shards into browser cache…' : 'Click to download and activate this model locally on WebGPU.') }}
                </span>
              </div>

              <!-- Action buttons -->
              <div class="flex flex-shrink-0 items-center gap-2">
                <Button
                  v-if="downloadState === 'idle'"
                  variant="primary"
                  class="h-[34px] flex cursor-pointer items-center gap-1.5 px-3.5 text-xs font-medium"
                  :disabled="!webgpuSupported"
                  @click="startDownload"
                >
                  <div class="i-solar:cloud-download-bold-duotone text-base" />
                  <span>Download & Activate</span>
                </Button>

                <Button
                  v-else-if="downloadState === 'downloading'"
                  variant="secondary"
                  class="h-[34px] flex cursor-pointer items-center gap-1.5 px-3 text-xs font-medium"
                  @click="cancelWebLlmDownload"
                >
                  <div class="i-solar:close-circle-bold-duotone text-base" />
                  <span>Cancel</span>
                </Button>

                <div
                  v-else-if="downloadState === 'ready'"
                  class="flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-600 font-bold dark:text-emerald-400"
                >
                  <div class="i-solar:check-circle-bold-duotone text-base" />
                  <span>Active & Ready</span>
                </div>

                <Button
                  v-else-if="downloadState === 'error'"
                  variant="primary"
                  class="h-[34px] flex cursor-pointer items-center gap-1.5 px-3.5 text-xs font-medium"
                  @click="startDownload"
                >
                  <div class="i-solar:restart-bold-duotone text-base" />
                  <span>Retry Download</span>
                </Button>
              </div>
            </div>

            <!-- Download progress bar -->
            <div v-if="downloadState === 'downloading'" class="flex flex-col gap-1.5 pt-1">
              <div class="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span class="truncate">{{ downloadStatusText }}</span>
                <span class="font-bold font-mono">{{ Math.floor(downloadProgress) }}%</span>
              </div>
              <div class="h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700">
                <div class="h-full rounded-full from-primary-500 to-indigo-500 bg-gradient-to-r transition-all duration-150" :style="{ width: `${downloadProgress}%` }" />
              </div>
            </div>

            <!-- Error message -->
            <div v-if="downloadState === 'error' && downloadErrorMessage" class="break-all text-[11px] text-red-600/80 dark:text-red-400/80">
              {{ downloadErrorMessage }}
            </div>
          </div>
        </div>
      </div>

      <!-- TAB 3: CUSTOM API KEY -->
      <div v-if="activeTab === 'custom'" class="flex flex-col gap-4">
        <!-- Cloud / Local Provider Matrix -->
        <div :class="['p-4 rounded-xl', 'bg-white/40 dark:bg-neutral-900/40', 'border border-neutral-200/60 dark:border-neutral-800/80', 'backdrop-blur-md', 'flex flex-col gap-3']">
          <div class="flex items-center justify-between">
            <span class="text-xs text-neutral-500 font-bold tracking-wider uppercase dark:text-neutral-400">Choose an AI Brain Provider</span>
            <span class="text-[10px] text-neutral-400">Alphabetical · Tap to select</span>
          </div>
          <ProviderPickerGrid
            :model-value="selectedProviderId"
            :providers="allChatProvidersMetadata"
            @select="onSelectProvider"
            @update:model-value="(id: string) => { selectedProviderId = id }"
          />
        </div>

        <!-- Action Anchor -->
        <div ref="actionTargetRef" class="flex flex-col scroll-mt-4 gap-3">
          <!-- Streamlined Inline Credentials Card -->
          <div
            v-if="inlineConfigProvider"
            class="border border-neutral-200/60 rounded-xl bg-white/70 p-4 shadow-sm backdrop-blur-md space-y-3 dark:border-neutral-800/80 dark:bg-neutral-900/70"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2.5">
                <div class="h-8 w-8 flex items-center justify-center rounded-lg bg-primary-500/10 text-primary-500">
                  <div :class="[inlineConfigProvider.iconColor || inlineConfigProvider.icon || 'i-solar:shield-keyhole-bold-duotone', 'h-5 w-5']" />
                </div>
                <div>
                  <h4 class="text-sm text-neutral-800 font-bold dark:text-neutral-100">
                    Configure {{ inlineConfigProvider.name }}
                  </h4>
                  <p class="text-[11px] text-neutral-500 dark:text-neutral-400">
                    Enter your API credentials to load AI models.
                  </p>
                </div>
              </div>

              <a
                v-if="inlineConfigProvider.consoleUrl"
                :href="inlineConfigProvider.consoleUrl"
                target="_blank"
                class="flex items-center gap-1 text-[11px] text-primary-500 font-semibold hover:underline"
              >
                <span>Get Key</span>
                <div class="i-solar:square-top-down-bold h-3.5 w-3.5" />
              </a>
            </div>

            <!-- API Key Field -->
            <div class="space-y-1.5">
              <label class="text-xs text-neutral-700 font-semibold dark:text-neutral-300">
                API Key <span class="text-red-500">*</span>
              </label>
              <div class="relative flex items-center">
                <input
                  v-model="apiKeyInput"
                  :type="showApiKey ? 'text' : 'password'"
                  :placeholder="getApiKeyPlaceholder(inlineConfigProvider.id)"
                  class="w-full border border-neutral-200 rounded-lg bg-white px-3 py-2 pr-10 text-xs text-neutral-800 font-mono outline-none transition dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-800 dark:text-neutral-100"
                  @keydown.enter="saveAndConnectInline"
                >
                <button
                  type="button"
                  class="absolute right-2.5 cursor-pointer text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200"
                  @click="showApiKey = !showApiKey"
                >
                  <div :class="showApiKey ? 'i-solar:eye-bold' : 'i-solar:eye-closed-bold'" class="h-4 w-4" />
                </button>
              </div>
            </div>

            <!-- Collapsible Base URL -->
            <div class="space-y-1">
              <button
                type="button"
                class="flex cursor-pointer items-center gap-1 text-[11px] text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300"
                @click="showBaseUrl = !showBaseUrl"
              >
                <div :class="showBaseUrl ? 'i-solar:alt-arrow-down-line-duotone' : 'i-solar:alt-arrow-right-line-duotone'" class="h-3.5 w-3.5" />
                <span>Advanced: Custom Base URL</span>
              </button>
              <div v-if="showBaseUrl" class="pt-1">
                <input
                  v-model="baseUrlInput"
                  type="text"
                  placeholder="https://api.example.com/v1"
                  class="w-full border border-neutral-200 rounded-lg bg-white px-3 py-1.5 text-xs text-neutral-800 font-mono outline-none transition dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-800 dark:text-neutral-100"
                >
              </div>
            </div>

            <!-- Action buttons -->
            <div class="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                class="cursor-pointer border border-neutral-200 rounded-lg px-3 py-1.5 text-xs text-neutral-600 font-semibold dark:border-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
                @click="handleCancelConfig"
              >
                Cancel
              </button>
              <button
                type="button"
                :disabled="!apiKeyInput.trim() || isSavingConfig"
                class="flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary-500 px-4 py-1.5 text-xs text-white font-bold shadow-md transition active:scale-95 disabled:cursor-not-allowed hover:bg-primary-600 disabled:opacity-50"
                @click="saveAndConnectInline"
              >
                <div v-if="isSavingConfig" class="i-solar:restart-square-bold h-3.5 w-3.5 animate-spin" />
                <span>{{ isSavingConfig ? 'Connecting…' : 'Save & Connect' }}</span>
              </button>
            </div>
          </div>

          <!-- 4-Item Model Section: Input Box, Discovered Dropdown, Get Models Trigger, Live Probe -->
          <div
            v-if="selectedProviderId && (isProviderConfigured || selectedChatProvider?.requiresCredentials === false)"
            :class="['p-4 rounded-xl', 'bg-white/40 dark:bg-neutral-900/40', 'border border-neutral-200/60 dark:border-neutral-800/80', 'backdrop-blur-md space-y-4']"
          >
            <!-- Section Header -->
            <div class="flex items-center justify-between">
              <span class="text-xs text-neutral-500 font-bold uppercase dark:text-neutral-400">Model Selection & Test</span>
              <span v-if="selectedChatProvider" class="text-[11px] text-neutral-400 font-semibold">
                {{ selectedChatProvider.name }}
              </span>
            </div>

            <!-- Item 1: Selected Model Input Box -->
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <label class="text-xs text-neutral-700 font-semibold dark:text-neutral-300">
                  Active Model ID <span class="text-red-500">*</span>
                </label>
                <span class="text-[10px] text-neutral-400">Type directly or pick below</span>
              </div>
              <input
                v-model="selectedModelId"
                type="text"
                placeholder="e.g. gemini-2.5-flash, gpt-4o-mini, mistral-large-latest"
                class="w-full border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 font-mono outline-none transition dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-800 dark:text-neutral-100"
              >
            </div>

            <!-- Item 2 & Item 3: Models Dropdown + Get Models Trigger -->
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <label class="text-xs text-neutral-700 font-semibold dark:text-neutral-300">
                  Discovered Models
                </label>
                <button
                  type="button"
                  :disabled="isLoadingActiveProviderModels"
                  class="flex cursor-pointer items-center gap-1 text-[11px] text-primary-500 font-bold hover:underline disabled:opacity-50"
                  @click="fetchLiveModels"
                >
                  <div :class="[isLoadingActiveProviderModels ? 'animate-spin' : '', 'i-solar:restart-square-bold h-3.5 w-3.5']" />
                  <span>{{ isLoadingActiveProviderModels ? 'Querying API…' : 'Get Models' }}</span>
                </button>
              </div>

              <div class="relative flex items-center">
                <select
                  :disabled="isLoadingActiveProviderModels || providerModels.length === 0"
                  :value="selectedModelId"
                  class="w-full cursor-pointer appearance-none border border-neutral-200 rounded-lg bg-white px-3 py-2 pr-8 text-xs text-neutral-800 outline-none transition dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-800 dark:text-neutral-100 disabled:opacity-60"
                  @change="onSelectModelFromDropdown"
                >
                  <option value="" disabled selected>
                    {{ isLoadingActiveProviderModels ? 'Querying API models…' : (providerModels.length > 0 ? 'Select a discovered model' : 'No Models Found') }}
                  </option>
                  <option
                    v-for="model in providerModels"
                    :key="model.id"
                    :value="model.id"
                  >
                    {{ model.name || model.id }}
                  </option>
                </select>
                <div class="pointer-events-none absolute right-2.5 text-neutral-400">
                  <div class="i-solar:alt-arrow-down-line-duotone h-4 w-4" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Universal Interactive Dialogue Simulator / Brain Verification (Active for ANY selected Model) -->
      <div
        v-if="selectedModelId && (isEngineSelected || isNativeDownloadSelected || selectedChatProvider?.requiresCredentials === false || isProviderConfigured)"
        class="animate-fadeIn border border-neutral-200/60 rounded-xl bg-white/40 p-4 backdrop-blur-md space-y-3 dark:border-neutral-800/80 dark:bg-neutral-900/40"
      >
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <div class="i-solar:play-circle-bold-duotone h-4.5 w-4.5 text-primary-500" />
            <span class="text-xs text-neutral-800 font-bold tracking-wider uppercase dark:text-neutral-200">
              Dialogue Simulator & Brain Verification
            </span>
          </div>
          <span class="text-[10px] text-neutral-400 font-mono">
            Testing: {{ selectedModelId }}
          </span>
        </div>

        <p class="text-[11px] text-neutral-500 leading-relaxed dark:text-neutral-400">
          Simulate a turn to verify your companion responds in-character, measures live latency, and confirms brain connectivity before proceeding.
        </p>

        <!-- Prompt Input & Run Button -->
        <div class="flex items-center gap-2">
          <input
            v-model="testSimulationPrompt"
            type="text"
            placeholder="Say hello and introduce yourself!"
            :disabled="probeState === 'connecting' || probeState === 'inferencing'"
            class="flex-1 border border-neutral-200 rounded-xl bg-white px-3 py-2 text-xs text-neutral-800 outline-none transition dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-800 dark:text-neutral-100 disabled:opacity-50"
            @keydown.enter="testBrainConnection"
          >
          <button
            type="button"
            :disabled="probeState === 'connecting' || probeState === 'inferencing' || !selectedModelId.trim()"
            :class="[
              'px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-xs cursor-pointer flex-shrink-0',
              probeState === 'connecting' || probeState === 'inferencing'
                ? 'bg-neutral-200 dark:bg-neutral-800 text-neutral-400 cursor-not-allowed'
                : 'bg-primary-600 hover:bg-primary-500 text-white shadow-primary-600/20 active:scale-95',
            ]"
            @click="testBrainConnection"
          >
            <div :class="[probeState === 'connecting' || probeState === 'inferencing' ? 'i-solar:refresh-circle-bold animate-spin h-3.5 w-3.5' : 'i-solar:play-bold h-3.5 w-3.5']" />
            <span>{{ probeState === 'connecting' || probeState === 'inferencing' ? 'Testing…' : 'Simulate Turn' }}</span>
          </button>
        </div>

        <!-- Progress Indicator -->
        <div
          v-if="probeState === 'connecting' || probeState === 'inferencing'"
          class="flex items-center gap-2 py-1 text-xs text-neutral-400 italic"
        >
          <div class="i-solar:refresh-circle-bold h-4 w-4 animate-spin text-primary-500" />
          <span>{{ probeState === 'connecting' ? 'Establishing provider connection…' : 'Generating in-character companion response…' }}</span>
        </div>

        <!-- Simulated Response Output Card -->
        <div
          v-if="probeState === 'verified' && probeResponseMessage"
          class="flex flex-col animate-fadeIn gap-2 border border-emerald-500/20 rounded-xl bg-emerald-500/5 p-3.5 text-xs"
        >
          <div class="flex items-center justify-between border-b border-emerald-500/15 pb-2">
            <div class="flex items-center gap-1.5 text-emerald-600 font-bold dark:text-emerald-400">
              <span class="h-2 w-2 rounded-full bg-emerald-500" />
              <span>Brain Active & Verified</span>
            </div>
            <div class="flex items-center gap-2 text-[10px] font-mono">
              <span v-if="probeBenchmarkMs !== null" class="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-700 font-bold dark:text-emerald-300">
                ⏱️ {{ probeBenchmarkMs }}ms TTFT
              </span>
              <span v-if="probeTokens !== null" class="rounded bg-primary-500/15 px-2 py-0.5 text-primary-700 font-bold dark:text-primary-300">
                📝 ~{{ probeTokens }} tokens
              </span>
              <span :class="['px-2 py-0.5 rounded font-bold', probeHasReasoning ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300']">
                {{ probeHasReasoning ? '🧠 Reasoning CoT' : '⚡ Direct Stream' }}
              </span>
            </div>
          </div>
          <p class="select-text whitespace-pre-wrap text-neutral-800 leading-relaxed dark:text-neutral-200">
            {{ probeResponseMessage }}
          </p>
        </div>

        <!-- Error Details Banner -->
        <div
          v-else-if="probeState === 'error' && probeErrorMessage"
          class="flex animate-fadeIn items-start gap-2.5 border border-red-500/20 rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400"
        >
          <div class="i-solar:danger-triangle-bold-duotone mt-0.5 h-4.5 w-4.5 flex-shrink-0 text-red-500" />
          <div class="min-w-0 flex-1">
            <span class="font-bold">Brain Connection Failed:</span>
            <p class="mt-0.5 break-all text-[11px] leading-snug">
              {{ probeErrorMessage }}
            </p>
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom Navigation Bar -->
    <div
      :class="[
        'h-14 border-t border-neutral-200/80 dark:border-neutral-800/80',
        'flex items-center justify-between flex-shrink-0 pt-2 mt-2',
      ]"
    >
      <button
        type="button"
        :class="[
          'flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium cursor-pointer',
          'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-white',
          'hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors',
        ]"
        @click="props.onPrevious"
      >
        <div :class="['i-solar:alt-arrow-left-line-duotone h-4 w-4']" />
        <span>{{ t('onboarding.shell.previous') }}</span>
      </button>

      <!-- Center Status Hint -->
      <div :class="['text-[11px] text-neutral-400 font-medium italic hidden sm:block text-center truncate max-w-sm']">
        <span v-if="verified" class="text-emerald-500 font-semibold not-italic dark:text-emerald-400">
          Brain connection verified! Ready to proceed.
        </span>
        <span v-else>
          Configure an AI model & test connection to unlock Next.
        </span>
      </div>

      <!-- Action Group: Skip Step + Next -->
      <div :class="['flex items-center gap-3']">
        <button
          type="button"
          :class="[
            'px-3.5 py-2 text-xs text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-white',
            'hover:bg-neutral-100 dark:hover:bg-white/5 rounded-xl transition-colors cursor-pointer',
          ]"
          @click="handleSkipClick"
        >
          {{ t('onboarding.shell.skip') }}
        </button>

        <Button
          variant="primary"
          size="md"
          :disabled="!verified"
          :class="[
            'flex items-center gap-2 rounded-xl bg-primary-600 hover:bg-primary-500 px-5 py-2',
            'text-xs font-semibold text-white shadow-md shadow-primary-600/25 transition-all active:scale-95 cursor-pointer',
            !verified ? 'opacity-40 cursor-not-allowed hover:bg-primary-600' : '',
          ]"
          @click="handleNextClick"
        >
          <span>{{ t('onboarding.shell.next') }}</span>
          <div :class="['i-solar:alt-arrow-right-line-duotone h-4 w-4']" />
        </Button>
      </div>
    </div>

    <!-- Skip Warning Guard Modal -->
    <div
      v-if="showSkipWarning"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div class="max-w-sm w-full border border-neutral-200 rounded-2xl bg-white p-5 shadow-2xl space-y-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div class="flex items-center gap-3 text-amber-500">
          <div class="i-solar:danger-triangle-bold-duotone text-2xl" />
          <h3 class="text-sm text-neutral-800 font-bold dark:text-neutral-100">
            Proceed Without an AI Brain?
          </h3>
        </div>
        <p class="text-xs text-neutral-600 leading-relaxed dark:text-neutral-300">
          Without an active AI model, your companion will not be able to talk, think, or reply to your voice and chat messages.
        </p>
        <div class="flex flex-col gap-2 pt-2">
          <button
            type="button"
            class="w-full cursor-pointer rounded-xl bg-primary-500 py-2.5 text-xs text-white font-bold shadow-md transition hover:bg-primary-600"
            @click="showSkipWarning = false"
          >
            Stay & Configure Brain (Recommended)
          </button>
          <button
            type="button"
            class="w-full cursor-pointer border border-neutral-200 rounded-xl py-2 text-xs text-neutral-500 font-semibold transition dark:border-neutral-700 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
            @click="confirmSkipAnyway"
          >
            Skip Anyway (Configure Later in Settings)
          </button>
        </div>
      </div>
    </div>

    <!-- Connected-account sign-in dialog -->
    <CloudflareConnectDialog
      v-model="isConnectModalOpen"
      @connected="handleAccountConnected"
    />
  </div>
</template>

<style scoped>
@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.animate-fadeIn {
  animation: fadeIn 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
</style>
