<script setup lang="ts">
import type { ChatProvider, SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { createAudioBlob } from '@proj-airi/stage-shared'
import { useIdleAnimations } from '@proj-airi/stage-ui/composables'
import { useLLM } from '@proj-airi/stage-ui/stores/llm'
import { useConsciousnessStore } from '@proj-airi/stage-ui/stores/modules/consciousness'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { useSystemOneStore } from '@proj-airi/stage-ui/stores/modules/system-one'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { getProviderDefinition } from '@proj-airi/stage-ui/stores/providers/catalog'
import { providerDeclaring, providerDefaultModel } from '@proj-airi/stage-ui/stores/providers/derived'
import { Button } from '@proj-airi/ui'
import {
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { createLegacyVoiceProfile } from '../voice-profile'
import { getErrorMessage, isRecord } from './type-guards'

interface Character {
  id: string
  name: string
  trigger: string
  copyrightIndex?: number
  tags: string
  traits: number[]
}

interface Props {
  modelValue: boolean
  selectedCharacters: Character[]
  copyrights: string[]
  genders: string[]
  boundModels: Record<string, string>
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'apply', payload: Record<string, { baseProvider: string, baseModel: string, baseVoice: string, idleAnimations?: string[] }>): void
}>()

const llmStore = useLLM()
const providersStore = useProvidersStore()
const speechStore = useSpeechStore()
const consciousnessStore = useConsciousnessStore()
const systemOneStore = useSystemOneStore()

const isSystemOneConfigured = computed(() => {
  if (!systemOneStore.configured)
    return false
  const p = systemOneStore.activeProvider
  // The sentinel engine is whichever provider declares the System-1 task.
  return Boolean(p && p !== 'none' && getProviderDefinition(p)?.tasks?.includes('system1'))
})

const state = ref<'idle' | 'loading' | 'results' | 'error'>('idle')
const errorMessage = ref('')

/** The provider that replays a saved profile; its definition declares the service. */
const wrapperProviderId = computed(() => providerDeclaring(PROVIDER_SERVICES.virtualVoiceProfiles) ?? '')

/** The voices a provider declares for speech, with the metadata the picker filters on. */
function declaredVoices(providerId: string) {
  return getProviderDefinition(providerId)?.taskVoices?.speech ?? []
}

/** The speech providers whose definitions declare voices. */
const voiceProviders = computed(() => (providersStore.configuredSpeechProvidersMetadata || [])
  .filter(meta => declaredVoices(meta.id).length > 0)
  .map(meta => ({ id: meta.id, label: meta.localizedName || meta.name })))

// Nothing is chosen here: the user picks the provider this run should consider.
const selectedProvider = ref<string>('')
const currentVoicePresets = computed(() => declaredVoices(selectedProvider.value))

const countdown = ref(15)
const countdownTimer = ref<ReturnType<typeof setInterval> | null>(null)
const isTimerPaused = ref(false)

function startCountdown() {
  clearCountdown()
  countdownTimer.value = setInterval(() => {
    if (isTimerPaused.value)
      return
    countdown.value--
    if (countdown.value <= 0) {
      clearCountdown()
      void runAutoConfiguration()
    }
  }, 1000)
}

function clearCountdown() {
  if (countdownTimer.value) {
    clearInterval(countdownTimer.value)
    countdownTimer.value = null
  }
}

function handlePauseTimer() {
  isTimerPaused.value = true
  clearCountdown()
}

function handleManualMatch() {
  clearCountdown()
  void runAutoConfiguration()
}

watch(selectedProvider, () => {
  handlePauseTimer()
})

interface Recommendation {
  characterId: string
  name: string
  voiceId: string
  rate: number
  pitch: number
  idleAnimations: string[]
  reasoning: string
}

const recommendations = ref<Recommendation[]>([])
const activePlayingId = ref<string | null>(null)

// Autocomplete and selection states
const { getAvailableModelMotions } = useIdleAnimations()
const dropdownOpenMap = ref<Record<string, boolean>>({})
const searchInputMap = ref<Record<string, string>>({})
const dropdownHighlightMap = ref<Record<string, number>>({})

function getFilteredDropdownOptions(rec: Recommendation) {
  const modelId = props.boundModels[rec.characterId]
  const motions = getAvailableModelMotions(modelId)
  const query = (searchInputMap.value[rec.characterId] || '').trim().toLowerCase()

  if (!query) {
    return motions.filter(m => !rec.idleAnimations.includes(m)).slice(0, 50)
  }

  return motions.filter(
    m => m.toLowerCase().includes(query) && !rec.idleAnimations.includes(m),
  )
}

function handleAddIdleAnimation(rec: Recommendation, val: string) {
  const cleanVal = val.trim()
  if (cleanVal && !rec.idleAnimations.includes(cleanVal)) {
    rec.idleAnimations.push(cleanVal)
  }
  searchInputMap.value[rec.characterId] = ''
  dropdownHighlightMap.value[rec.characterId] = 0
}

function handleRemoveIdleAnimation(rec: Recommendation, anim: string) {
  rec.idleAnimations = rec.idleAnimations.filter(a => a !== anim)
}

function handleToggleIdleAnimation(rec: Recommendation, anim: string) {
  if (rec.idleAnimations.includes(anim)) {
    handleRemoveIdleAnimation(rec, anim)
  }
  else {
    handleAddIdleAnimation(rec, anim)
  }
}

function selectHighlightedAnim(rec: Recommendation) {
  const opts = getFilteredDropdownOptions(rec)
  const idx = dropdownHighlightMap.value[rec.characterId] || 0
  if (opts.length > 0 && idx < opts.length) {
    handleAddIdleAnimation(rec, opts[idx])
  }
  else {
    const val = searchInputMap.value[rec.characterId] || ''
    handleAddIdleAnimation(rec, val)
  }
}

function highlightNext(rec: Recommendation) {
  const opts = getFilteredDropdownOptions(rec)
  if (opts.length > 0) {
    const current = dropdownHighlightMap.value[rec.characterId] || 0
    dropdownHighlightMap.value[rec.characterId] = (current + 1) % opts.length
  }
}

function highlightPrev(rec: Recommendation) {
  const opts = getFilteredDropdownOptions(rec)
  if (opts.length > 0) {
    const current = dropdownHighlightMap.value[rec.characterId] || 0
    dropdownHighlightMap.value[rec.characterId] = (current - 1 + opts.length) % opts.length
  }
}

function onAnimInputBlur(rec: Recommendation) {
  setTimeout(() => {
    dropdownOpenMap.value[rec.characterId] = false
  }, 150)
}
let activeAudio: HTMLAudioElement | null = null

watch(() => props.modelValue, (isOpen) => {
  if (isOpen) {
    state.value = 'idle'
    recommendations.value = []
    errorMessage.value = ''
    stopAudio()
    // The provider this run considers starts blank; the user picks it.
    selectedProvider.value = ''
    countdown.value = 15
    isTimerPaused.value = false
    startCountdown()
  }
  else {
    stopAudio()
    clearCountdown()
  }
})

function stopAudio() {
  if (activeAudio) {
    activeAudio.pause()
    activeAudio = null
  }
  activePlayingId.value = null
}

async function runAutoConfiguration() {
  state.value = 'loading'
  try {
    if (props.selectedCharacters.length === 0) {
      recommendations.value = []
      state.value = 'results'
      return
    }

    // Path 1: System 1 fast non-autoregressive decision engine
    if (isSystemOneConfigured.value) {
      try {
        const results = await Promise.all(
          props.selectedCharacters.map(async (c) => {
            const series = props.copyrights[c.copyrightIndex ?? -1] || 'Unknown Series'
            const gender = props.genders[Number(c.traits[0] || 0)] || 'Unknown'
            const charGender = gender.toLowerCase()

            let candidateVoices = currentVoicePresets.value
            if (charGender.includes('female')) {
              const filtered = currentVoicePresets.value.filter(v => v.gender?.toLowerCase() === 'female')
              if (filtered.length > 0)
                candidateVoices = filtered
            }
            else if (charGender.includes('male')) {
              const filtered = currentVoicePresets.value.filter(v => v.gender?.toLowerCase() === 'male')
              if (filtered.length > 0)
                candidateVoices = filtered
            }

            const voiceCriteria: Record<string, string> = {}
            for (const v of candidateVoices) {
              voiceCriteria[v.id] = `${v.name}: ${v.gender || ''}${v.accent
                ? ` (${v.accent})`
                : ''}. ${v.description || ''}`.trim()
            }

            const modelId = props.boundModels[c.id]
            const motions = getAvailableModelMotions(modelId)

            const questions: Record<string, unknown> = {
              best_voice_id: {
                type: 'choice',
                instructions: `Which voice ID best captures the acoustic profile and character traits of ${c.name}?`,
                criteria: voiceCriteria,
              },
              pitch_modifier: {
                type: 'choice',
                instructions: `What speech pitch multiplier best fits ${c.name}'s vocal range and canon traits?`,
                criteria: {
                  '0.70': 'Extremely low / heavy bass pitch (0.70x).',
                  '0.75': 'Deep growling / imposing low pitch (0.75x).',
                  '0.80': 'Noticeably lowered / resonant pitch (0.80x).',
                  '0.85': 'Moderate baritone pitch reduction (0.85x).',
                  '0.90': 'Slightly deeper pitch (0.90x).',
                  '0.95': 'Slightly lower pitch (0.95x).',
                  '1.00': 'Default natural pitch without shifting (1.00x).',
                  '1.05': 'Slightly higher pitch (1.05x).',
                  '1.10': 'Noticeably higher / bright pitch (1.10x).',
                  '1.15': 'Youthful / higher pitch (1.15x).',
                  '1.20': 'Very high / childlike pitch (1.20x).',
                },
              },
              speed_rate: {
                type: 'choice',
                instructions: `What delivery speed multiplier best conveys ${c.name}'s speaking cadence?`,
                criteria: {
                  '0.80': 'Very slow, ponderous delivery (0.80x).',
                  '0.85': 'Slow, deliberate, measured cadence (0.85x).',
                  '0.90': 'Measured, calm pacing (0.90x).',
                  '0.95': 'Slightly relaxed pace (0.95x).',
                  '1.00': 'Standard natural conversational speed (1.00x).',
                  '1.05': 'Brisk, lively cadence (1.05x).',
                  '1.10': 'Fast, energetic cadence (1.10x).',
                  '1.15': 'Very rapid delivery (1.15x).',
                },
              },
            }

            if (motions.length > 0) {
              const motionCriteria: Record<string, string> = {}
              for (const m of motions.slice(0, 25)) {
                motionCriteria[m] = `Animation: ${m}`
              }
              questions.idle_motion = {
                type: 'choice',
                instructions: `Which idle motion animation best conveys ${c.name}'s personality and physical demeanor?`,
                criteria: motionCriteria,
              }
            }

            const statePayload = `Character Profile:
Name: ${c.name}
Series: ${series}
Gender: ${gender}
Description/Traits: ${c.tags}`

            const res = await systemOneStore.execute(statePayload, questions)
            const matchedVoiceId = res.answers?.best_voice_id?.choice || candidateVoices[0]?.id || currentVoicePresets.value[0]?.id || ''
            const rawPitch = res.answers?.pitch_modifier?.choice
            const matchedPitch = rawPitch
              ? Number.parseFloat(rawPitch)
              : 1.0
            const rawRate = res.answers?.speed_rate?.choice
            const matchedRate = rawRate
              ? Number.parseFloat(rawRate)
              : 1.0
            const chosenMotion = res.answers?.idle_motion?.choice
            const idleAnimations = chosenMotion
              ? [chosenMotion]
              : (motions.length > 0
                  ? [motions[0]]
                  : [])
            const confidence = res.answers?.best_voice_id?.confidence
            const sentinelMetadata = providersStore.getProviderMetadata(systemOneStore.activeProvider)
            const provName = sentinelMetadata?.localizedName || sentinelMetadata?.name || systemOneStore.activeProvider

            return {
              characterId: c.id,
              name: c.name,
              voiceId: matchedVoiceId,
              rate: Number.isNaN(matchedRate)
                ? 1.0
                : matchedRate,
              pitch: Number.isNaN(matchedPitch)
                ? 1.0
                : matchedPitch,
              idleAnimations,
              reasoning: `Matched via System 1 (${provName})${confidence
                ? ` (${Math.round(confidence * 100)}% conf)`
                : ''}.`,
            }
          }),
        )

        recommendations.value = results
        state.value = 'results'
        return
      }
      catch (sysErr) {
        console.warn('[AutoVoiceConfigModal] System 1 matching failed, falling back to LLM:', sysErr)
        // Graceful fallback to autoregressive LLM below
      }
    }

    // Path 2: Graceful fallback to autoregressive LLM
    const activeModel = consciousnessStore.activeModel
    const activeProviderName = consciousnessStore.activeProvider
    if (!activeModel || !activeProviderName) {
      throw new Error('No active LLM configured in settings.')
    }
    const providerInstance = await providersStore.getProviderInstance<ChatProvider>(activeProviderName)
    if (!providerInstance) {
      throw new Error('Failed to retrieve active provider instance.')
    }

    const castList = props.selectedCharacters.map((c) => {
      const series = props.copyrights[c.copyrightIndex ?? -1] || 'Unknown Series'
      const gender = props.genders[Number(c.traits[0] || 0)] || 'Unknown'
      return `- ID: "${c.id}", Name: "${c.name}", Series: "${series}", Gender: "${gender}", Description/Traits: ${c.tags}`
    }).join('\n')

    const voicesList = currentVoicePresets.value.map((v) => {
      return `- ID: "${v.id}", Name: "${v.name}", Gender: "${v.gender}", Description: ${v.description}`
    }).join('\n')

    // Format motions list for LLM matching
    const characterMotionsText = props.selectedCharacters.map((c) => {
      const modelId = props.boundModels[c.id]
      const motions = getAvailableModelMotions(modelId)
      return `Character: "${c.name}" (ID: "${c.id}") - Available Idle Motions: [${motions.join(', ')}]`
    }).join('\n')

    const systemMsg = `You are a professional character setup director. 
For each of the provided characters:
1. Match them with the single best-fitting voice from the available voice list of the selected provider.
2. Suggest optimal speech "rate" (speech speed, normally 1.0, range 0.7 to 1.4) and "pitch" (speech pitch, normally 1.0, range 0.7 to 1.4) matching their canon description.
3. Suggest 1 to 3 best-fitting "idleAnimations" selected ONLY from their specific "Available Idle Motions" list. Do not invent any animation names that are not in their list.

Return ONLY a raw JSON array matching this schema (no markdown formatting, no wrapping text):
[
  {
    "characterId": "the character ID string",
    "voiceId": "the selected voice ID from the available voices list",
    "rate": 1.0,
    "pitch": 1.0,
    "idleAnimations": ["motion1", "motion2"],
    "reasoning": "A 1-sentence explanation of why this configuration fits the character."
  }
]`

    const userMsg = `AVAILABLE VOICES FOR PROVIDER:\n${voicesList}\n\nCHARACTERS & AVAILABLE IDLE MOTIONS:\n${characterMotionsText}\n\nCHARACTERS PROFILE INFO:\n${castList}`

    const response = await llmStore.generate(activeModel, providerInstance, [
      { role: 'system', content: systemMsg },
      { role: 'user', content: userMsg },
    ])

    const rawText = (response.text || '').trim()
    let cleanJson = rawText
    const match = rawText.match(/```(?:json)?([\s\S]*?)```/)
    if (match) {
      cleanJson = match[1].trim()
    }

    const parsed: unknown = JSON.parse(cleanJson)
    if (!Array.isArray(parsed)) {
      throw new TypeError('LLM did not return a valid array.')
    }

    recommendations.value = parsed.map((item: unknown) => {
      const candidate = isRecord(item) ? item : {}
      const characterId = typeof candidate.characterId === 'string' ? candidate.characterId : ''
      const candidateName = typeof candidate.name === 'string' ? candidate.name : ''
      const voiceId = typeof candidate.voiceId === 'string' ? candidate.voiceId : ''
      const reasoning = typeof candidate.reasoning === 'string' ? candidate.reasoning : ''

      let char = props.selectedCharacters.find(c => c.id === characterId)
      if (!char && candidateName) {
        char = props.selectedCharacters.find(c => c.name.toLowerCase() === candidateName.toLowerCase())
      }
      return {
        characterId: char ? char.id : characterId,
        name: char
          ? char.name
          : (candidateName || 'Unknown'),
        voiceId: voiceId || currentVoicePresets.value[0]?.id || '',
        rate: typeof candidate.rate === 'number'
          ? candidate.rate
          : 1.0,
        pitch: typeof candidate.pitch === 'number'
          ? candidate.pitch
          : 1.0,
        idleAnimations: Array.isArray(candidate.idleAnimations)
          ? candidate.idleAnimations.filter((animation): animation is string => typeof animation === 'string')
          : [],
        reasoning: reasoning || 'Automatically matched via LLM.',
      }
    })

    state.value = 'results'
  }
  catch (err: unknown) {
    console.error('[AutoVoiceConfigModal] Recommendation failed:', err)
    errorMessage.value = getErrorMessage(err, 'Unknown error occurred during analysis.')
    state.value = 'error'
  }
}

async function playPreview(rec: Recommendation) {
  if (activePlayingId.value === rec.characterId) {
    stopAudio()
    return
  }

  stopAudio()
  activePlayingId.value = rec.characterId

  try {
    const provider = await providersStore.getProviderInstance<SpeechProviderWithExtraOptions<string, unknown>>(wrapperProviderId.value)
    if (!provider) {
      throw new Error('The saved-profile provider is not active.')
    }

    const baseProvider = selectedProvider.value
    if (!baseProvider) {
      throw new Error('Choose a speech provider first.')
    }
    const baseModel = providerDefaultModel(baseProvider)
    const testText = `Hello, I am ${rec.name}. How does my voice sound?`

    // Save a temporary voice profile to speechStore to run pitch and rate effects via the proxy
    const tempProfileId = 'voice_profile_auto_preview'
    const tempProfile = createLegacyVoiceProfile({
      id: tempProfileId,
      name: 'Voice Profile Auto Preview',
      baseProvider,
      baseModel,
      baseVoice: rec.voiceId,
      effects: {
        pitch: rec.pitch,
        rate: rec.rate,
        volume: 1.0,
        asmr: 0,
        radio: 0,
        robot: 0,
        reverb: 0,
        spatial: 0,
      },
    }, 'flatten')

    console.info('[AutoVoiceConfigModal] Saving temporary preview voice profile:', tempProfile)

    // Trigger array replacement to ensure LocalStorage/Vue reactivity runs
    const currentProfiles = [
      ...(speechStore.savedVoiceProfiles || []),
    ]
    const profileIdx = currentProfiles.findIndex(p => p.id === tempProfileId)
    if (profileIdx !== -1) {
      currentProfiles[profileIdx] = tempProfile
    }
    else {
      currentProfiles.push(tempProfile)
    }
    speechStore.savedVoiceProfiles = currentProfiles

    const audioData = await speechStore.speech(
      provider,
      'virtual',
      testText,
      tempProfileId,
    )

    if (activePlayingId.value !== rec.characterId)
      return

    const audioUrl = URL.createObjectURL(createAudioBlob(audioData))
    const audio = new Audio(audioUrl)
    audio.addEventListener('ended', () => {
      if (activePlayingId.value === rec.characterId) {
        activePlayingId.value = null
      }
    })
    activeAudio = audio
    audio.play()
  }
  catch (err: unknown) {
    toast.error(getErrorMessage(err, 'Failed to play voice preview.'))
    activePlayingId.value = null
  }
}

function handleApply() {
  const payload: Record<string, { baseProvider: string, baseModel: string, baseVoice: string, idleAnimations?: string[] }> = {}
  const baseProvider = selectedProvider.value
  if (!baseProvider) {
    throw new Error('Choose a speech provider first.')
  }
  const baseModel = providerDefaultModel(baseProvider)

  const currentProfiles = [
    ...(speechStore.savedVoiceProfiles || []),
  ]

  recommendations.value.forEach((rec) => {
    const profileId = `voice_profile_${rec.name.trim()}_auto`

    const newProfile = createLegacyVoiceProfile({
      id: profileId,
      name: `${rec.name} (Auto)`,
      baseProvider,
      baseModel,
      baseVoice: rec.voiceId,
      effects: {
        pitch: rec.pitch,
        rate: rec.rate,
        volume: 1.0,
        asmr: 0,
        radio: 0,
        robot: 0,
        reverb: 0,
        spatial: 0,
      },
    }, 'flatten')

    console.info(`[AutoVoiceConfigModal] Saving final configured voice profile for ${rec.name}:`, newProfile)

    const profileIdx = currentProfiles.findIndex(p => p.id === profileId)
    if (profileIdx !== -1) {
      currentProfiles[profileIdx] = newProfile
    }
    else {
      currentProfiles.push(newProfile)
    }

    payload[rec.characterId] = {
      baseProvider: wrapperProviderId.value,
      baseModel: 'virtual',
      baseVoice: profileId,
      idleAnimations: [...rec.idleAnimations],
    }
  })

  speechStore.savedVoiceProfiles = currentProfiles

  emit('apply', payload)
  emit('update:modelValue', false)
  toast.success('Successfully applied character voice & motion configurations!')
}
</script>

<template>
  <DialogRoot :open="modelValue" @update:open="emit('update:modelValue', $event)">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-md" />
      <DialogContent
        class="border-neutral-205 fixed left-1/2 top-1/2 z-[10000] m-0 max-h-[85vh] max-w-2xl w-[90vw] flex flex-col overflow-hidden border rounded-2xl bg-white shadow-2xl -translate-x-1/2 -translate-y-1/2 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <!-- Header -->
        <div class="border-b border-neutral-200 p-6 dark:border-neutral-800">
          <div class="flex items-center gap-2">
            <div class="text-primary-505 shadow-primary-505/10 rounded-xl bg-primary-500/10 p-2 shadow-sm">
              <div class="i-solar:magic-stick-3-bold-duotone animate-pulse text-xl" />
            </div>
            <DialogTitle class="text-base text-neutral-800 font-bold dark:text-neutral-100">
              Magic Character Configurator
            </DialogTitle>
          </div>
        </div>

        <!-- Body Content -->
        <div class="min-h-[250px] flex flex-1 flex-col overflow-y-auto bg-white p-6 dark:bg-neutral-900">
          <!-- Idle / Countdown State -->
          <div v-if="state === 'idle'" class="flex flex-1 flex-col items-center justify-center gap-6 py-6">
            <div class="text-center space-y-1">
              <h4 class="text-sm text-neutral-800 font-bold dark:text-neutral-200">
                Auto-Matching configuration
              </h4>
              <p class="max-w-sm text-xs text-neutral-500 leading-normal dark:text-neutral-400">
                Matches your cast with the best voices and motions. Adjust provider settings below or begin immediately.
              </p>
            </div>

            <!-- Provider Selection & Match actions -->
            <div class="max-w-sm w-full border border-neutral-200 rounded-xl bg-neutral-50/50 p-4 space-y-4 dark:border-neutral-800 dark:bg-neutral-950/20">
              <div class="flex flex-col gap-1.5">
                <label class="dark:text-neutral-450 text-[10px] text-neutral-500 font-bold tracking-wider uppercase">Voice Provider</label>
                <select
                  v-model="selectedProvider"
                  class="w-full border border-neutral-200 rounded-lg bg-white px-3 py-2 text-xs text-neutral-800 outline-none dark:border-neutral-800 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-200"
                >
                  <option value="">
                    Choose a speech provider...
                  </option>
                  <option v-for="provider in voiceProviders" :key="provider.id" :value="provider.id">
                    {{ provider.label }}
                  </option>
                </select>
              </div>

              <!-- Decision Engine Badge -->
              <div class="flex items-center justify-between border-t border-neutral-200/60 pt-2 dark:border-neutral-800/60">
                <span class="dark:text-neutral-450 text-[10px] text-neutral-500 font-bold tracking-wider uppercase">Engine</span>
                <span
                  v-if="isSystemOneConfigured"
                  class="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-600 font-semibold dark:text-emerald-400"
                >
                  <div class="i-solar:bolt-bold text-xs" />
                  System 1 ({{ systemOneStore.activeProvider }})
                </span>
                <span
                  v-else
                  class="inline-flex items-center gap-1 rounded-md bg-neutral-500/10 px-2 py-0.5 text-[10px] text-neutral-500 font-semibold dark:text-neutral-400"
                >
                  LLM Fallback ({{ consciousnessStore.activeModel || 'Standard' }})
                </span>
              </div>

              <div class="flex items-center gap-2 pt-2">
                <Button variant="primary" class="h-9 flex-1 text-xs font-bold" @click="handleManualMatch">
                  Match Now
                </Button>

                <button
                  v-if="!isTimerPaused"
                  class="dark:hover:bg-neutral-850 h-9 w-9 flex items-center justify-center border border-neutral-200 rounded-lg bg-white text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900 hover:bg-neutral-50 dark:text-neutral-400"
                  title="Pause countdown"
                  @click="handlePauseTimer"
                >
                  <div class="i-solar:pause-bold text-sm" />
                </button>
              </div>
            </div>

            <!-- Sleek countdown loading bar -->
            <div class="max-w-sm w-full flex flex-col gap-2">
              <div class="flex items-center justify-between text-[10px] text-neutral-500 dark:text-neutral-400">
                <span>{{ isTimerPaused ? 'Timer Paused' : `Auto-matching in ${countdown}s...` }}</span>
                <span class="font-mono">{{ Math.round((countdown / 15) * 100) }}%</span>
              </div>
              <div class="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                <div
                  class="h-full bg-primary-500 transition-all duration-300 ease-out"
                  :style="{ width: isTimerPaused ? '0%' : `${(countdown / 15) * 100}%` }"
                />
              </div>
            </div>
          </div>

          <!-- Loading State -->
          <div v-else-if="state === 'loading'" class="flex flex-1 flex-col items-center justify-center gap-4 py-8">
            <div class="h-10 w-10 flex items-center justify-center rounded-full bg-primary-500/15 text-primary-400">
              <span class="i-solar:restart-square-outline animate-spin text-2xl" />
            </div>
            <div class="text-center">
              <h4 class="text-sm text-neutral-800 font-bold dark:text-neutral-200">
                Analyzing Cast Profiles
              </h4>
              <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                matching characters with the best voice presets and idle loop animations...
              </p>
            </div>
          </div>

          <!-- Error State -->
          <div v-else-if="state === 'error'" class="flex flex-1 flex-col items-center justify-center gap-4 py-8">
            <div class="h-10 w-10 flex items-center justify-center rounded-full bg-red-500/10 text-red-500">
              <span class="i-solar:shield-warning-bold text-2xl" />
            </div>
            <div class="text-center">
              <h4 class="text-sm text-neutral-800 font-bold dark:text-neutral-200">
                Configuration Failed
              </h4>
              <p class="mt-1 text-xs text-red-500 dark:text-red-400">
                {{ errorMessage }}
              </p>
            </div>
            <Button variant="secondary" class="mt-2 text-xs" @click="runAutoConfiguration">
              Retry Configuration
            </Button>
          </div>

          <!-- Results Review State -->
          <div v-else-if="state === 'results'" class="flex flex-col gap-4">
            <p class="text-xs text-neutral-600 leading-normal dark:text-neutral-400">
              Review and adjust the recommended voice presets, speed/pitch modifiers, and idle animation overrides for each character. Click Apply to save assignments for all characters at once.
            </p>

            <div class="flex flex-col gap-3">
              <div
                v-for="rec in recommendations"
                :key="rec.characterId"
                class="border-neutral-205 flex flex-col border rounded-xl bg-neutral-50/50 p-4 dark:border-neutral-800 dark:bg-neutral-950/20"
              >
                <!-- Character & Voice Selector Row -->
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <!-- Character title -->
                  <div class="flex items-center gap-2">
                    <div class="text-primary-505 i-solar:user-circle-bold-duotone shrink-0 text-lg dark:text-primary-400" />
                    <span class="text-sm text-neutral-800 font-bold dark:text-neutral-100">{{ rec.name }}</span>
                  </div>

                  <!-- Voice settings controls -->
                  <div class="flex items-center gap-3">
                    <!-- Dropdown preset picker -->
                    <select
                      v-model="rec.voiceId"
                      class="border border-neutral-200 rounded-lg bg-white px-2 py-1 text-xs text-neutral-700 outline-none dark:border-neutral-800 focus:border-primary-500 dark:bg-neutral-900 dark:text-neutral-300"
                    >
                      <option v-for="voice in currentVoicePresets" :key="voice.id" :value="voice.id">
                        {{ voice.name }} ({{ voice.gender }})
                      </option>
                    </select>

                    <!-- Preview voice btn -->
                    <button
                      class="h-7 flex items-center gap-1 border border-neutral-200 rounded bg-neutral-100 px-2.5 text-xs text-neutral-700 transition-colors dark:border-none dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                      @click="playPreview(rec)"
                    >
                      <span
                        :class="activePlayingId === rec.characterId ? 'i-solar:pause-circle-bold-duotone text-primary-500 dark:text-primary-400 animate-pulse' : 'i-solar:play-stream-bold-duotone'"
                        class="shrink-0 text-sm"
                      />
                      <span>{{ activePlayingId === rec.characterId ? 'Stop' : 'Preview' }}</span>
                    </button>
                  </div>
                </div>

                <!-- Sliders Row -->
                <div class="grid grid-cols-1 mt-3.5 gap-4 border-t border-neutral-200 pt-3 sm:grid-cols-2 dark:border-neutral-800/40">
                  <!-- Pitch slider -->
                  <div class="flex flex-col gap-1">
                    <div class="flex items-center justify-between text-[10px] text-neutral-500 dark:text-neutral-400">
                      <span>Pitch Modifier</span>
                      <span class="text-primary-600 font-mono dark:text-primary-400">{{ rec.pitch.toFixed(2) }}x</span>
                    </div>
                    <input
                      v-model.number="rec.pitch"
                      type="range"
                      min="0.7"
                      max="1.4"
                      step="0.05"
                      class="h-1 cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-primary-500 dark:bg-neutral-800"
                    >
                  </div>

                  <!-- Speed Rate slider -->
                  <div class="flex flex-col gap-1">
                    <div class="flex items-center justify-between text-[10px] text-neutral-500 dark:text-neutral-400">
                      <span>Speed Rate</span>
                      <span class="text-primary-600 font-mono dark:text-primary-400">{{ rec.rate.toFixed(2) }}x</span>
                    </div>
                    <input
                      v-model.number="rec.rate"
                      type="range"
                      min="0.7"
                      max="1.4"
                      step="0.05"
                      class="h-1 cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-primary-500 dark:bg-neutral-800"
                    >
                  </div>
                </div>

                <!-- Idle Loop / Cycle Animations Override -->
                <div class="mt-3.5 flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800/40">
                  <label class="dark:text-neutral-450 text-[10px] text-neutral-500 font-bold">
                    Idle Loop Override
                  </label>

                  <!-- Autocomplete Input -->
                  <div class="relative w-full">
                    <input
                      v-model="searchInputMap[rec.characterId]"
                      type="text"
                      placeholder="Search and add animation name..."
                      class="w-full border border-neutral-200 rounded-lg bg-white px-2.5 py-1.5 text-xs text-neutral-800 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300 focus:outline-none focus:ring-1 focus:ring-primary-500/50"
                      @focus="dropdownOpenMap[rec.characterId] = true"
                      @blur="onAnimInputBlur(rec)"
                      @keydown.enter.prevent="selectHighlightedAnim(rec)"
                      @keydown.down.prevent="highlightNext(rec)"
                      @keydown.up.prevent="highlightPrev(rec)"
                    >

                    <!-- Dropdown Options -->
                    <div
                      v-if="dropdownOpenMap[rec.characterId] && getFilteredDropdownOptions(rec).length > 0"
                      class="absolute left-0 right-0 z-50 mt-1 max-h-32 overflow-y-auto border border-neutral-200 rounded-lg bg-white shadow-xl dark:border-neutral-800 dark:bg-neutral-900"
                    >
                      <div
                        v-for="(opt, idx) in getFilteredDropdownOptions(rec)"
                        :key="opt"
                        :class="[
                          'cursor-pointer px-3 py-1 text-[11px] text-neutral-750 dark:text-neutral-300 transition-colors hover:bg-primary-500/10 hover:text-primary-500',
                          (dropdownHighlightMap[rec.characterId] || 0) === idx ? 'bg-primary-500/15 text-primary-500' : '',
                        ]"
                        @mousedown="handleAddIdleAnimation(rec, opt)"
                      >
                        {{ opt }}
                      </div>
                    </div>
                  </div>

                  <!-- Accumulated Tags List -->
                  <div v-if="rec.idleAnimations.length > 0" class="flex flex-wrap gap-1.5 pt-0.5">
                    <span
                      v-for="anim in rec.idleAnimations"
                      :key="anim"
                      class="flex items-center gap-1 rounded bg-primary-500/10 px-2.5 py-0.5 text-[9px] text-primary-500 font-medium dark:text-primary-400"
                    >
                      {{ anim }}
                      <button type="button" class="ml-1 text-[10px] text-neutral-400 font-bold hover:text-red-400 focus:outline-none" @click="handleRemoveIdleAnimation(rec, anim)">
                        &times;
                      </button>
                    </span>
                  </div>

                  <!-- Dynamic Quick Add Presets -->
                  <div v-if="getAvailableModelMotions(props.boundModels[rec.characterId]).length > 0" class="flex flex-wrap items-center gap-1">
                    <span class="mr-1 text-[9px] text-neutral-400 dark:text-neutral-500">Quick Add:</span>
                    <button
                      v-for="preset in getAvailableModelMotions(props.boundModels[rec.characterId]).slice(0, 6)"
                      :key="preset"
                      type="button"
                      class="rounded bg-neutral-100 px-1.5 py-0.5 text-[9px] text-neutral-600 dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-400 hover:text-white dark:hover:bg-neutral-700"
                      @click="handleToggleIdleAnimation(rec, preset)"
                    >
                      + {{ preset }}
                    </button>
                  </div>
                </div>

                <!-- Reasoning text -->
                <p class="mt-3.5 border-t border-neutral-200 pt-2 text-[11px] text-neutral-600 leading-normal italic dark:border-neutral-800/40 dark:text-neutral-400">
                  💡 {{ rec.reasoning }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div class="flex justify-end gap-2 border-t border-neutral-200 bg-neutral-50/50 px-6 py-4 dark:border-neutral-800 dark:bg-neutral-900/30">
          <Button
            variant="secondary"
            class="h-9 px-4 text-xs font-semibold"
            @click="emit('update:modelValue', false)"
          >
            Cancel
          </Button>
          <Button
            v-if="state === 'results'"
            variant="primary"
            class="h-9 px-5 text-xs font-bold"
            @click="handleApply"
          >
            Apply Assignments
          </Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
