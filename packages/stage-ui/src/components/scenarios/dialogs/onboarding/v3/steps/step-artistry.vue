<script setup lang="ts">
import { ArtistryDriverSettings } from '@proj-airi/inference-sdk/provider-settings'
import { useArtistryDriverSettingsHost } from '@proj-airi/stage-ui/composables'
import { useDisplayModelsStore } from '@proj-airi/stage-ui/stores/display-models'
import { useArtistryStore } from '@proj-airi/stage-ui/stores/modules/artistry'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import ArtPreviewModal from '../components/art-preview-modal.vue'

import { listArtistryDrivers } from '../../../../../../libs/artistry/catalog'
import { useArtistryProviderSettingsStore } from '../../../../../../stores/modules/artistry-provider-settings'
import { getOnboardingCardData } from '../../card-data'
import { useOnboardingV3Draft } from '../stores/useOnboardingV3Draft'
import { buildArtistryPromptFromPersona } from '../types'

const props = defineProps<{
  onNext: () => void
  onPrevious: () => void
}>()

const { t } = useI18n()

const draft = useOnboardingV3Draft()
const artistryStore = useArtistryStore()
const artistrySettingsStore = useArtistryProviderSettingsStore()
const displayModelsStore = useDisplayModelsStore()
const artistryHost = useArtistryDriverSettingsHost()

// --- State Bindings ---
const selectedProvider = ref<string>(draft.state.artistryProvider || '')
const selectedModel = ref<string>(draft.state.artistryModel || '')
const visualPrompt = ref<string>(draft.state.artistryVisualPrompt || '')
const directorEnabled = ref<boolean>(draft.state.artistryDirectorEnabled !== false)
const directorTarget = ref<'assistant' | 'user'>(draft.state.artistryDirectorTarget || 'assistant')
const imageJournalToolEnabled = ref<boolean>(draft.state.artistryImageJournalToolEnabled || false)

// --- Active Vessel Context & Auto-Injection ---
const activeVesselName = computed(() => {
  const modelId = draft.state.vesselDisplayModelId
  if (!modelId)
    return 'Avatar'
  const found = displayModelsStore.displayModels.find(m => m.id === modelId)
  return found?.name || modelId
})

const hasPersonaTags = computed(() => (draft.state.customCharacterTags?.length ?? 0) > 0)

const promptSourceLabel = computed(() => {
  if (hasPersonaTags.value) {
    const name = draft.state.companionName
      || getOnboardingCardData(draft.state.customCharacterCardBundle)?.name
      || activeVesselName.value
    return `${name} (Persona Tags)`
  }
  return activeVesselName.value
})

function buildPromptFromPersona(): string {
  const charName = draft.state.companionName
    || getOnboardingCardData(draft.state.customCharacterCardBundle)?.name
    || (activeVesselName.value !== 'Avatar'
      ? activeVesselName.value
      : undefined)
  return buildArtistryPromptFromPersona(
    charName,
    draft.state.customCharacterTags || [],
    draft.state.customCharacterSeries,
  )
}

function getVesselDefaultPrompt(modelId?: string): string {
  const mid = (modelId || '').toLowerCase()
  if (mid.includes('hiyori')) {
    return 'masterpiece, best quality, 1girl, hiyori, brown twin tails with blue hair ribbons, brown hair, gentle blue eyes, anime school uniform with blue ribbon tie, clean lineart, soft watercolor anime style,'
  }
  if (mid.includes('avatar') || mid.includes('vrm')) {
    return 'masterpiece, best quality, 1girl, avatarsample_a, dark hair, blue eyes, modern anime casual jacket, expressive eyes, vibrant colors,'
  }
  return 'masterpiece, best quality, 1girl, vibrant anime illustration, beautiful lighting, expressive features, clean lines,'
}

// Seed visual prompt on first load if empty or holding stale vessel file placeholders
onMounted(() => {
  const isStaleVesselDefault = /\.(?:zip|vrm|pmx|pmd|skel|moc3)/i.test(visualPrompt.value)
    || visualPrompt.value.includes('custom avatar')
  if (!visualPrompt.value.trim() || isStaleVesselDefault) {
    if (hasPersonaTags.value) {
      visualPrompt.value = buildPromptFromPersona()
    }
    else {
      visualPrompt.value = getVesselDefaultPrompt(draft.state.vesselDisplayModelId)
    }
    syncDraft()
  }
})

function resetToPersonaPrompt() {
  if (hasPersonaTags.value) {
    visualPrompt.value = buildPromptFromPersona()
  }
  else {
    visualPrompt.value = getVesselDefaultPrompt(draft.state.vesselDisplayModelId)
  }
  syncDraft()
}

function resetToDefaultPrompt() {
  visualPrompt.value = getVesselDefaultPrompt(draft.state.vesselDisplayModelId)
  syncDraft()
}

function appendStyle(styleTag: string) {
  const trimmed = visualPrompt.value.trim()
  if (trimmed.endsWith(',')) {
    visualPrompt.value = `${trimmed} ${styleTag}`
  }
  else if (trimmed.length > 0) {
    visualPrompt.value = `${trimmed}, ${styleTag}`
  }
  else {
    visualPrompt.value = styleTag
  }
  syncDraft()
}

// --- Providers Configuration ---
// The drivers this build ships, described by their own declarations. A provider that
// needs no setup simply has no required fields.
const providers = computed(() => [
  ...listArtistryDrivers().map((driver) => {
    const settings = artistrySettingsStore.get(driver.id)
    const configured = (driver.fields ?? [])
      .filter(field => field.required)
      .every(field => String(settings[field.key] ?? '').trim().length > 0)

    return {
      id: driver.id,
      name: driver.name,
      badge: configured ? 'Ready' : 'Needs setup',
      badgeColor: configured
        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
        : 'bg-amber-500/10 text-amber-400 border-amber-500/20',
      desc: driver.description || '',
      icon: driver.icon || 'i-solar:magic-stick-3-bold-duotone',
    }
  }),
  {
    id: 'none',
    name: 'None (Disabled)',
    badge: 'Disabled',
    badgeColor: 'bg-neutral-500/10 text-neutral-400 border-neutral-500/20',
    desc: 'Bypass all image generation and visual manifestations.',
    icon: 'i-solar:forbidden-circle-bold-duotone',
  },
])

// The model control lives in the driver's own settings; mirror it into the draft so the
// starter card records what the user actually chose.
watch(() => artistryStore.activeModel, (model) => {
  selectedModel.value = model ?? ''
  syncDraft()
})

watch(selectedProvider, () => {
  // The chosen model belongs to the provider that offered it, so switching clears it.
  selectedModel.value = ''
  syncDraft()
})

// --- Preview Modal ---
const isPreviewModalOpen = ref(false)

function openPreviewModal() {
  isPreviewModalOpen.value = true
}

// --- Sync to Draft ---
function syncDraft() {
  draft.setArtistry({
    provider: selectedProvider.value,
    model: selectedModel.value,
    visualPrompt: visualPrompt.value,
    directorEnabled: directorEnabled.value,
    directorTarget: directorTarget.value,
    imageJournalToolEnabled: imageJournalToolEnabled.value,
  })
}

onBeforeUnmount(() => {
  syncDraft()
})

function handleNext() {
  syncDraft()
  props.onNext()
}
</script>

<template>
  <div :class="['w-full max-w-4xl mx-auto flex flex-col justify-between flex-1 space-y-4 my-auto animate-fadeIn select-none']">
    <!-- Top Header -->
    <div>
      <div :class="['flex items-center gap-2 text-xs text-neutral-400 mb-0.5']">
        <span :class="['text-primary-500 dark:text-primary-400 font-medium']">{{ t('onboarding.steps.artistry.label') }}</span>
        <span>• {{ t('onboarding.steps.artistry.subtitle') }}</span>
      </div>
      <h2 :class="['text-2xl font-bold tracking-tight text-neutral-900 dark:text-white']">
        {{ t('onboarding.steps.artistry.title') }}
      </h2>
      <p :class="['text-xs text-neutral-500 dark:text-neutral-400 mt-0.5']">
        {{ t('onboarding.steps.artistry.description') }}
      </p>
    </div>

    <!-- Scrollable Workspace Container -->
    <div :class="['space-y-4 overflow-y-auto max-h-[58vh] pr-1.5 custom-scrollbar']">
      <!-- 1. BACKEND PROVIDER & DYNAMIC SETUP ROW -->
      <div :class="['rounded-2xl border border-neutral-200 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] p-4.5 space-y-4 shadow-sm']">
        <div :class="['flex items-center justify-between']">
          <span :class="['text-xs font-bold text-neutral-800 dark:text-neutral-200 flex items-center gap-2']">
            <span>🎨</span> Image Generation Backend & Engine
          </span>
          <span :class="['text-[10px] text-neutral-400']">Global Synthesizer</span>
        </div>

        <!-- Provider Selection Horizontal Grid -->
        <div :class="['grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs']">
          <div
            v-for="p in providers"
            :key="p.id"
            :class="[
              'cursor-pointer p-3 rounded-xl border transition-all text-left flex flex-col justify-between',
              selectedProvider === p.id
                ? 'border-primary-500 bg-primary-500/5 dark:bg-primary-500/10 shadow-sm'
                : 'border-neutral-200 dark:border-white/10 bg-neutral-50/50 dark:bg-white/[0.01] hover:border-neutral-300 dark:hover:border-white/20',
            ]"
            @click="selectedProvider = p.id"
          >
            <div>
              <div :class="['flex items-center justify-between gap-1']">
                <div :class="[p.icon, 'text-lg', selectedProvider === p.id ? 'text-primary-500' : 'text-neutral-400']" />
                <div v-if="selectedProvider === p.id" :class="['i-solar:check-circle-bold text-primary-500 text-sm shrink-0']" />
              </div>
              <div :class="['text-xs font-bold mt-2 text-neutral-900 dark:text-neutral-100 line-clamp-1']">
                {{ p.name }}
              </div>
              <span :class="['mt-1 inline-block rounded px-1.5 py-0.5 text-[9px] font-medium border', p.badgeColor]">
                {{ p.badge }}
              </span>
            </div>
          </div>
        </div>

        <!-- Everything this provider needs, rendered from its own declaration. Nothing is
             selected on a first run, so there is nothing to configure yet: an empty id is
             not a missing provider. -->
        <div v-if="selectedProvider && selectedProvider !== 'none'" :class="['pt-2 border-t border-neutral-200 dark:border-white/5']">
          <ArtistryDriverSettings v-bind="artistryHost" :driver-id="selectedProvider" />
        </div>
      </div>

      <!-- 2. CHARACTER VISUAL STYLE & LIVE PREVIEW -->
      <div :class="['rounded-2xl border border-neutral-200 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] p-4.5 space-y-3 shadow-sm']">
        <div :class="['flex items-center justify-between']">
          <span :class="['text-xs font-bold text-neutral-800 dark:text-neutral-200 flex items-center gap-2']">
            <span>👗</span> Character Visual Style & LoRA Prefix
          </span>
          <span :class="['text-[10px] bg-primary-500/10 text-primary-600 dark:text-primary-300 px-2 py-0.5 rounded-full border border-primary-500/20 font-medium']">
            ✨ Auto-injected from {{ promptSourceLabel }}
          </span>
        </div>
        <p :class="['text-[11px] text-neutral-500 dark:text-neutral-400 leading-normal']">
          Pre-pended to every image generation prompt for consistent character appearance, hair, eye color, and art style across generated scenes and selfies.
        </p>

        <!-- Prompt Field with Bottom Right Preview Button -->
        <div :class="['relative']">
          <textarea
            v-model="visualPrompt"
            rows="3"
            :class="['w-full rounded-xl bg-neutral-100 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 p-3 pb-10 text-xs text-neutral-800 dark:text-neutral-200 font-mono leading-relaxed focus:border-primary-500 focus:outline-none resize-none']"
            placeholder="e.g. masterpiece, best quality, 1girl, blue eyes..."
            @input="syncDraft"
          />
          <div :class="['absolute bottom-2.5 left-3 right-3 flex items-center justify-between']">
            <div :class="['flex items-center gap-2']">
              <button
                v-if="hasPersonaTags"
                type="button"
                :class="['text-[10px] text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 font-medium transition-colors cursor-pointer flex items-center gap-1']"
                @click="resetToPersonaPrompt"
              >
                <span>✨</span>
                <span>Reset to Persona Tags</span>
              </button>
              <span v-if="hasPersonaTags" :class="['text-neutral-300 dark:text-neutral-700 text-xs']">•</span>
              <button
                type="button"
                :class="['text-[10px] text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors cursor-pointer']"
                @click="resetToDefaultPrompt"
              >
                ↺ Reset to Vessel Default
              </button>
            </div>
            <button
              type="button"
              :disabled="selectedProvider === 'none'"
              :class="[
                'px-3 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer',
                selectedProvider !== 'none'
                  ? 'bg-primary-600 hover:bg-primary-500 text-white shadow-primary-600/30'
                  : 'bg-neutral-200 dark:bg-white/10 text-neutral-400 cursor-not-allowed',
              ]"
              @click="openPreviewModal"
            >
              <span>🎨</span>
              <span>Preview</span>
            </button>
          </div>
        </div>

        <!-- Preset Style Chips -->
        <div :class="['flex items-center gap-1.5 flex-wrap pt-0.5 text-[10px]']">
          <span :class="['text-neutral-400 mr-1']">Add Aesthetic:</span>
          <button
            type="button"
            :class="['px-2.5 py-1 rounded-full bg-neutral-100 dark:bg-white/5 hover:bg-neutral-200 dark:hover:bg-white/10 text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-white/10 transition-colors cursor-pointer']"
            @click="appendStyle('Studio Ghibli meadow lighting,')"
          >
            + Ghibli Meadow
          </button>
          <button
            type="button"
            :class="['px-2.5 py-1 rounded-full bg-neutral-100 dark:bg-white/5 hover:bg-neutral-200 dark:hover:bg-white/10 text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-white/10 transition-colors cursor-pointer']"
            @click="appendStyle('Cyberpunk neon rim lighting, night rain,')"
          >
            + Cyberpunk Neon
          </button>
          <button
            type="button"
            :class="['px-2.5 py-1 rounded-full bg-neutral-100 dark:bg-white/5 hover:bg-neutral-200 dark:hover:bg-white/10 text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-white/10 transition-colors cursor-pointer']"
            @click="appendStyle('Makoto Shinkai volumetric clouds, radiant sky,')"
          >
            + Shinkai Sky
          </button>
          <button
            type="button"
            :class="['px-2.5 py-1 rounded-full bg-neutral-100 dark:bg-white/5 hover:bg-neutral-200 dark:hover:bg-white/10 text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-white/10 transition-colors cursor-pointer']"
            @click="appendStyle('Cozy warm cafe interior, soft bokeh,')"
          >
            + Cozy Cafe
          </button>
        </div>
      </div>

      <!-- 3. CINEMATIC AUTONOMY (AUTONOMOUS DIRECTOR) -->
      <div :class="['rounded-2xl border border-neutral-200 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] p-4.5 space-y-3.5 shadow-sm']">
        <div :class="['flex items-start justify-between gap-4']">
          <div :class="['flex items-start gap-3']">
            <span :class="['text-2xl mt-0.5']">🎬</span>
            <div>
              <div :class="['text-xs font-bold text-neutral-900 dark:text-white flex items-center gap-2']">
                <span>Cinematic Autonomy (Autonomous Director)</span>
                <span :class="['text-[9px] bg-primary-500/10 text-primary-500 dark:text-primary-400 px-2 py-0.5 rounded-full border border-primary-500/20 font-medium']">
                  Background Loop
                </span>
              </div>
              <p :class="['text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5 max-w-xl leading-normal']">
                A parallel 2nd-LLM evaluator that analyzes ongoing conversation and autonomously synthesizes background imagery and selfies during emotional story climaxes.
              </p>
            </div>
          </div>

          <!-- Switch Toggle -->
          <button
            type="button"
            :class="[
              'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none',
              directorEnabled ? 'bg-primary-600' : 'bg-neutral-200 dark:bg-neutral-700',
            ]"
            @click="directorEnabled = !directorEnabled; syncDraft()"
          >
            <span
              :class="[
                'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out',
                directorEnabled ? 'translate-x-5' : 'translate-x-0',
              ]"
            />
          </button>
        </div>

        <!-- Input Trigger Mode Selector (Enabled only when Director is ON) -->
        <div v-if="directorEnabled" :class="['pt-3 border-t border-neutral-200 dark:border-white/5 space-y-2']">
          <span :class="['text-xs font-semibold text-neutral-800 dark:text-neutral-200 block']">
            Evaluation Trigger Mode
          </span>
          <div :class="['grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs']">
            <!-- Companion Reaction / Output (Default) -->
            <div
              :class="[
                'cursor-pointer p-3 rounded-xl border transition-all text-left',
                directorTarget === 'assistant'
                  ? 'border-primary-500 bg-primary-500/5 dark:bg-primary-500/10'
                  : 'border-neutral-200 dark:border-white/10 bg-neutral-50/50 dark:bg-white/[0.01]',
              ]"
              @click="directorTarget = 'assistant'; syncDraft()"
            >
              <div :class="['flex items-center justify-between font-bold text-neutral-900 dark:text-white']">
                <span>🌟 Companion Reaction (Default)</span>
                <span :class="['text-[9px] bg-primary-500/20 text-primary-600 dark:text-primary-300 px-1.5 py-0.2 rounded font-medium']">Impact Focus</span>
              </div>
              <p :class="['text-[10px] text-neutral-500 dark:text-neutral-400 mt-1 leading-normal']">
                Evaluates what the companion replied: <code>User &rarr; LLM Reply &rarr; Director</code>. Best for natural scene reactivity.
              </p>
            </div>

            <!-- User Input (Standard) -->
            <div
              :class="[
                'cursor-pointer p-3 rounded-xl border transition-all text-left',
                directorTarget === 'user'
                  ? 'border-primary-500 bg-primary-500/5 dark:bg-primary-500/10'
                  : 'border-neutral-200 dark:border-white/10 bg-neutral-50/50 dark:bg-white/[0.01]',
              ]"
              @click="directorTarget = 'user'; syncDraft()"
            >
              <div :class="['flex items-center justify-between font-bold text-neutral-900 dark:text-white']">
                <span>👤 User Input</span>
                <span :class="['text-[9px] bg-neutral-200 dark:bg-white/10 text-neutral-500 dark:text-neutral-400 px-1.5 py-0.2 rounded font-medium']">Prompt Focus</span>
              </div>
              <p :class="['text-[10px] text-neutral-500 dark:text-neutral-400 mt-1 leading-normal']">
                Evaluates user's incoming message immediately before the companion speaks.
              </p>
            </div>
          </div>
        </div>
      </div>

      <!-- 4. IN-CHARACTER GENERATION TOOL (IMAGE_JOURNAL) -->
      <div :class="['rounded-2xl border border-neutral-200 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] p-4.5 space-y-3 shadow-sm']">
        <div :class="['flex items-start justify-between gap-4']">
          <div :class="['flex items-start gap-3']">
            <span :class="['text-2xl mt-0.5']">🖌️</span>
            <div>
              <div :class="['text-xs font-bold text-neutral-900 dark:text-white flex items-center gap-2']">
                <span>In-Character Generation Tool</span>
                <span :class="['text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/15 text-purple-600 dark:text-purple-300 font-semibold']">
                  image_journal
                </span>
                <span :class="['text-[9px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-2 py-0.5 rounded-full border border-emerald-500/20 font-medium']">
                  Direct Tool Call
                </span>
              </div>
              <p :class="['text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 max-w-xl leading-normal']">
                Equips your companion with the direct <code>image_journal</code> tool schema so they can actively paint illustrations or take selfies on request. When disabled, the autonomous Director can still paint background scenes, but the companion's prompt context remains completely pristine without tool schema pollution.
              </p>
            </div>
          </div>

          <!-- Switch Toggle -->
          <button
            type="button"
            :class="[
              'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none mt-1',
              imageJournalToolEnabled ? 'bg-purple-600' : 'bg-neutral-200 dark:bg-neutral-700',
            ]"
            @click="imageJournalToolEnabled = !imageJournalToolEnabled; syncDraft()"
          >
            <span
              :class="[
                'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out',
                imageJournalToolEnabled ? 'translate-x-5' : 'translate-x-0',
              ]"
            />
          </button>
        </div>
      </div>
    </div>

    <!-- Modals -->

    <ArtPreviewModal
      v-model:open="isPreviewModalOpen"
      :prompt="visualPrompt"
      :provider="selectedProvider"
      :model="selectedModel"
    />

    <!-- Bottom Navigation Buttons -->
    <div :class="['flex items-center justify-between pt-2 border-t border-neutral-200 dark:border-white/5']">
      <button
        type="button"
        :class="['px-4 py-2 rounded-xl bg-neutral-100 dark:bg-white/5 hover:bg-neutral-200 dark:hover:bg-white/10 text-neutral-700 dark:text-neutral-300 text-xs font-medium border border-neutral-200 dark:border-white/10 transition-colors cursor-pointer']"
        @click="props.onPrevious"
      >
        {{ t('onboarding.shell.previous') }}
      </button>

      <button
        type="button"
        :class="['px-5 py-2 rounded-xl bg-primary-600 hover:bg-primary-500 text-white text-xs font-semibold shadow-md shadow-primary-600/30 transition-colors cursor-pointer']"
        @click="handleNext"
      >
        {{ t('onboarding.shell.next') }}
      </button>
    </div>
  </div>
</template>
