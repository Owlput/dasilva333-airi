<script setup lang="ts">
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { ArtistryDriverSettings } from '@proj-airi/inference-sdk/provider-settings'
import { runArtistryJob } from '@proj-airi/stage-shared'
import { useArtistryDriverSettingsHost } from '@proj-airi/stage-ui/composables'
import { getArtistryDriver, listArtistryDrivers } from '@proj-airi/stage-ui/libs/artistry/catalog'
import { useBackgroundStore } from '@proj-airi/stage-ui/stores/background'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useArtistryStore } from '@proj-airi/stage-ui/stores/modules/artistry'
import { useArtistryProviderSettingsStore } from '@proj-airi/stage-ui/stores/modules/artistry-provider-settings'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import { artistryGenerateHeadless } from '../../../../../../apps/stage-tamagotchi/src/shared/eventa'

const router = useRouter()
const artistryStore = useArtistryStore()
const artistrySettingsStore = useArtistryProviderSettingsStore()
const backgroundStore = useBackgroundStore()
const airiCardStore = useAiriCardStore()
const artistryHost = useArtistryDriverSettingsHost()

const {
  activeProvider,
  activeModel,
  providerOptions,
} = storeToRefs(artistryStore)

const generateInvoke = useElectronEventaInvoke(artistryGenerateHeadless)

// --- Provider Options ---
// The tiles the studio offers: every driver this build ships, described by its own
// declaration. Nothing here knows which vendors exist.
const driverTiles = computed(() => listArtistryDrivers().map((driver) => {
  const settings = artistrySettingsStore.get(driver.id)
  const required = (driver.fields ?? []).filter(field => field.required)
  const configured = required.every(field => String(settings[field.key] ?? '').trim().length > 0)

  return {
    id: driver.id,
    name: driver.name,
    badge: configured ? 'Ready' : 'Needs setup',
    badgeColor: configured
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    description: driver.description || '',
    icon: driver.icon || 'i-solar:gallery-round-bold-double',
    configRoute: `/settings/providers/artistry/${driver.id}`,
  }
}))

const providers = computed(() => [
  ...driverTiles.value,
  {
    id: 'none',
    name: 'None (Disabled)',
    badge: 'Disabled',
    badgeColor: 'bg-neutral-500/10 text-neutral-600 dark:text-neutral-400 border-neutral-500/20',
    description: 'Bypass and disable image generation globally.',
    icon: 'i-solar:forbidden-circle-bold-duotone',
    configRoute: '/settings/modules/artistry',
  },
])

// --- Playground State ---
interface GeneratedPreviewItem {
  id: string
  url: string
  base64?: string
  prompt: string
  provider: string
  model: string
  dimensions: string
  duration: string
  timestamp: number
}

const presetPromptTemplates = [
  {
    label: '🌸 Anime Teahouse',
    prompt: 'A serene traditional anime teahouse in spring surrounded by blooming sakura blossoms, soft sunlight filtering through paper shoji screens, vibrant watercolor aesthetic, high detail',
  },
  {
    label: '🌃 Cyberpunk Shinjuku',
    prompt: 'A vibrant rain-slicked cyberpunk alley in Neo Tokyo at night, glowing holographic signs, neon reflections in puddles, atmospheric fog, cinematic lighting, 8k resolution',
  },
  {
    label: '🍃 Ghibli Meadow',
    prompt: 'A sun-drenched rolling green meadow with colorful wildflowers under puffy cumulus clouds, hand-painted anime background style, Studio Ghibli inspired, warm peaceful breeze',
  },
  {
    label: '☕ Cozy Rainy Cafe',
    prompt: 'A warm and cozy coffee shop interior seen from inside looking out at rain drops on the window, steaming mug of latte art, vintage wooden furniture, soft ambient bokeh',
  },
  {
    label: '🌌 Cosmic Aurora',
    prompt: 'A breathtaking starry night sky filled with a glowing purple and turquoise aurora borealis over a quiet frozen lake, reflective ice, celestial dreamscape',
  },
  {
    label: '🎋 Bamboo Sanctuary',
    prompt: 'A tranquil Japanese bamboo grove with morning mist rising between emerald stalks, stone lantern path, golden sunbeams, meditative atmosphere',
  },
]

const testPrompt = ref('A serene traditional anime teahouse in spring surrounded by blooming sakura blossoms, soft sunlight, vibrant watercolor aesthetic')
const isGenerating = ref(false)
const generationElapsedSeconds = ref(0)
const generationStatusLabel = ref('Synthesizing...')
const generationError = ref('')
const notificationMessage = ref('')

const recentGenerations = ref<GeneratedPreviewItem[]>([])
const activePreviewIndex = ref(0)

const currentPreviewItem = computed<GeneratedPreviewItem | null>(() => {
  if (recentGenerations.value.length === 0)
    return null
  return recentGenerations.value[activePreviewIndex.value] || recentGenerations.value[0]
})

function applyPresetPrompt(promptText: string) {
  testPrompt.value = promptText
}

/** The driver behind the current selection, if this build ships one. */
const activeDriver = computed(() => getArtistryDriver(activeProvider.value))

/**
 * Render one picture in the browser through the same declaration the Electron main
 * process runs. There is no per-vendor branch here and no separate preview path: the
 * driver decides how its vendor is asked.
 */
async function renderInBrowser(providerId: string, prompt: string) {
  const driver = getArtistryDriver(providerId)
  if (!driver)
    throw new Error(`No artistry provider named '${providerId}' is installed.`)

  const result = await runArtistryJob(
    driver.job,
    {
      prompt,
      model: activeModel.value || undefined,
      options: JSON.parse(JSON.stringify(providerOptions.value ?? {})),
    },
    artistrySettingsStore.get(providerId),
  )

  if (!result.ok)
    throw new Error(result.error)

  const bytes = result.artifact?.base64
  const url = bytes
    ? (bytes.startsWith('data:image/')
        ? bytes
        : `data:image/png;base64,${bytes}`)
    : result.artifact?.url

  if (!url)
    throw new Error('No image output was returned from the generator.')

  return { url, base64: bytes ?? '' }
}

// --- Live Generation Runner ---
async function generatePreviewImage() {
  const selectedProvider = activeProvider.value

  if (!selectedProvider) {
    generationError.value = 'No artistry provider is selected. Pick one of the providers above to generate.'
    return
  }

  if (selectedProvider === 'none') {
    generationError.value = 'Image generation is currently set to None (Disabled). Please select an active provider.'
    return
  }

  if (!testPrompt.value.trim()) {
    generationError.value = 'Please enter a prompt describing the image to generate.'
    return
  }

  isGenerating.value = true
  generationError.value = ''
  notificationMessage.value = ''
  generationElapsedSeconds.value = 0
  generationStatusLabel.value = 'Initiating image synthesis...'

  const timer = setInterval(() => {
    generationElapsedSeconds.value = Number((generationElapsedSeconds.value + 0.1).toFixed(1))
  }, 100)

  const startTime = Date.now()

  try {
    let resultImageUrl = ''
    let resultBase64 = ''

    const providerId = selectedProvider
    const modelId = activeModel.value || ''

    generationStatusLabel.value = `Dispatching to ${activeDriver.value?.name ?? providerId}...`

    if (generateInvoke) {
      // The main process runs the driver declaration; the browser path below runs the
      // very same one, so a preview cannot behave differently from the real thing.
      const res = await generateInvoke({
        prompt: testPrompt.value,
        model: modelId || undefined,
        provider: providerId,
        options: JSON.parse(JSON.stringify(providerOptions.value ?? {})),
        settings: JSON.parse(JSON.stringify(artistrySettingsStore.get(providerId))),
      })

      if (res?.error)
        throw new Error(res.error)

      if (res?.base64) {
        resultBase64 = res.base64
        resultImageUrl = res.base64.startsWith('data:image/')
          ? res.base64
          : `data:image/png;base64,${res.base64}`
      }
      else if (res?.imageUrl) {
        resultImageUrl = res.imageUrl
      }
    }
    else {
      const rendered = await renderInBrowser(providerId, testPrompt.value)
      resultImageUrl = rendered.url
      resultBase64 = rendered.base64
    }

    if (!resultImageUrl)
      throw new Error('No image output was returned from the generator.')

    const duration = `${((Date.now() - startTime) / 1000).toFixed(1)}s`
    const newItem: GeneratedPreviewItem = {
      id: `preview-${Date.now()}`,
      url: resultImageUrl,
      base64: resultBase64,
      prompt: testPrompt.value,
      provider: providerId,
      model: modelId || 'Auto / Default',
      dimensions: 'provider default',
      duration,
      timestamp: Date.now(),
    }

    // Keep up to 6 items in memory
    recentGenerations.value = [
      newItem,
      ...recentGenerations.value.slice(0, 5),
    ]
    activePreviewIndex.value = 0
  }
  catch (err: unknown) {
    console.error('[Artistry Studio] Generation error:', err)
    generationError.value = err?.message || String(err) || 'Generation failed'
  }
  finally {
    clearInterval(timer)
    isGenerating.value = false
  }
}

// --- Action: Set as Stage Background ---
async function setAsStageBackground(item: GeneratedPreviewItem) {
  try {
    notificationMessage.value = 'Applying background to active stage...'
    const response = await fetch(item.url)
    const blob = await response.blob()

    const title = `Preview ${new Date().toLocaleTimeString()} - ${item.provider}`
    const bgId = await backgroundStore.addBackground('scene', blob, title, item.prompt, null)

    // Assign to active card
    const activeCard = airiCardStore.activeCard
    if (activeCard) {
      if (!activeCard.extensions)
        activeCard.extensions = {} as unknown
      if (!(activeCard.extensions as unknown).airi)
        (activeCard.extensions as unknown).airi = {}
      if (!(activeCard.extensions as unknown).airi.modules)
        (activeCard.extensions as unknown).airi.modules = {}
      ;(activeCard.extensions as unknown).airi.modules.activeBackgroundId = bgId
    }

    notificationMessage.value = '✨ Successfully set as active stage background!'
    setTimeout(() => {
      notificationMessage.value = ''
    }, 4000)
  }
  catch (err: unknown) {
    console.error('[Artistry Studio] Failed to apply background:', err)
    generationError.value = `Failed to apply background: ${err?.message || String(err)}`
  }
}

// --- Action: Save to Backgrounds Library ---
async function saveToLibrary(item: GeneratedPreviewItem) {
  try {
    const response = await fetch(item.url)
    const blob = await response.blob()
    const title = `Artistry ${new Date().toLocaleTimeString()} (${item.provider})`
    await backgroundStore.addBackground('scene', blob, title, item.prompt, null)

    notificationMessage.value = '💾 Saved to Stage Backgrounds library!'
    setTimeout(() => {
      notificationMessage.value = ''
    }, 3000)
  }
  catch (err: unknown) {
    console.error('[Artistry Studio] Failed to save image:', err)
    generationError.value = `Failed to save image: ${err?.message || String(err)}`
  }
}

// --- Action: Download Image ---
function downloadImage(item: GeneratedPreviewItem) {
  const link = document.createElement('a')
  link.href = item.url
  link.download = `airi-artistry-${item.provider}-${Date.now()}.jpg`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

onMounted(() => {
  // Nothing to prefetch: a driver's model list is read on demand from its own settings page.
})
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Header -->
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg text-neutral-800 font-bold md:text-2xl dark:text-neutral-100">
          Artistry & Image Studio
        </h2>
        <p class="text-xs text-neutral-400 dark:text-neutral-500">
          Configure active generation backends, test custom prompts in the live studio, and apply generated artwork directly to the avatar stage.
        </p>
      </div>

      <div
        v-if="notificationMessage"
        class="flex animate-fade-in items-center gap-2 border border-emerald-500/30 rounded-xl bg-emerald-500/10 px-3.5 py-1.5 text-xs text-emerald-600 font-medium dark:text-emerald-300"
      >
        <div class="i-solar:check-circle-bold text-base" />
        <span>{{ notificationMessage }}</span>
      </div>
    </div>

    <!-- Two-Column Studio Layout -->
    <div class="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <!-- ================= LEFT COLUMN: Provider Switchboard ================= -->
      <div class="flex flex-col gap-4 lg:col-span-4">
        <div class="border border-neutral-200 rounded-2xl bg-white p-5 space-y-4 dark:border-neutral-800 dark:bg-neutral-900/50">
          <div class="flex items-center justify-between">
            <h3 class="flex items-center gap-2 text-sm text-neutral-800 font-bold dark:text-neutral-200">
              <div class="i-solar:palette-bold-duotone text-primary-500" />
              Active Backend
            </h3>
            <span class="text-[11px] text-neutral-400">Global Engine</span>
          </div>

          <!-- Provider Cards List -->
          <div class="flex flex-col gap-2">
            <div
              v-for="p in providers"
              :key="p.id"
              :class="[
                'relative cursor-pointer rounded-xl border p-3.5 transition-all text-left',
                activeProvider === p.id
                  ? 'border-primary-500 bg-primary-500/5 dark:border-primary-500/80 dark:bg-primary-500/10 shadow-sm'
                  : 'border-neutral-200 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-800/20 hover:border-neutral-300 dark:hover:border-neutral-700',
              ]"
              @click="activeProvider = p.id"
            >
              <div class="flex items-start justify-between gap-2">
                <div class="flex items-center gap-2.5">
                  <div :class="[p.icon, 'text-xl shrink-0', activeProvider === p.id ? 'text-primary-500' : 'text-neutral-400']" />
                  <div>
                    <div class="text-xs text-neutral-800 font-bold dark:text-neutral-100">
                      {{ p.name }}
                    </div>
                    <span :class="['mt-0.5 inline-block rounded px-1.5 py-0.2 text-[9px] font-medium border', p.badgeColor]">
                      {{ p.badge }}
                    </span>
                  </div>
                </div>
                <div
                  v-if="activeProvider === p.id"
                  class="i-solar:check-circle-bold shrink-0 text-base text-primary-500"
                />
              </div>
              <p class="mt-2 text-[11px] text-neutral-500 leading-tight dark:text-neutral-400">
                {{ p.description }}
              </p>
            </div>
          </div>

          <!-- Provider Inline Quick Config -->
          <!-- Quick config: rendered from the active driver's own declaration -->
          <ArtistryDriverSettings v-if="activeProvider !== 'none'" v-bind="artistryHost" :driver-id="activeProvider" />
          <!-- Deep Provider Settings Link -->
          <div v-if="activeProvider && activeProvider !== 'none'" class="border-t border-neutral-100 pt-3 dark:border-neutral-800">
            <button
              type="button"
              class="w-full flex items-center justify-between rounded-xl bg-neutral-100 px-3 py-2 text-xs text-neutral-700 font-medium transition-colors dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-200 dark:hover:bg-neutral-700"
              @click="router.push(`/settings/providers/artistry/${activeProvider}`)"
            >
              <span>Provider Settings & Keys</span>
              <div class="i-solar:arrow-right-bold-duotone text-sm" />
            </button>
          </div>
        </div>
      </div>

      <!-- ================= RIGHT COLUMN: Interactive Studio & Live Canvas ================= -->
      <div class="flex flex-col gap-5 lg:col-span-8">
        <!-- Inspiration Prompt Presets -->
        <div class="border border-neutral-200 rounded-2xl bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900/50">
          <div class="mb-2 flex items-center justify-between">
            <span class="flex items-center gap-1.5 text-xs text-neutral-500 font-bold dark:text-neutral-400">
              <div class="i-solar:magic-stick-bold-duotone text-amber-500" />
              Preset Inspiration Prompts
            </span>
            <span class="text-[10px] text-neutral-400">Click to load into composer</span>
          </div>

          <div class="flex flex-wrap gap-2">
            <button
              v-for="preset in presetPromptTemplates"
              :key="preset.label"
              type="button"
              class="border border-neutral-200 rounded-lg bg-neutral-50 px-2.5 py-1 text-xs text-neutral-700 font-medium transition-all dark:border-neutral-700 hover:border-primary-400 dark:bg-neutral-800/60 hover:bg-primary-50/50 dark:text-neutral-300 dark:hover:border-primary-500 dark:hover:bg-primary-950/20"
              @click="applyPresetPrompt(preset.prompt)"
            >
              {{ preset.label }}
            </button>
          </div>

          <!-- Prompt Textarea -->
          <div class="mt-4 flex flex-col gap-2">
            <label class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
              Prompt Composer
            </label>
            <textarea
              v-model="testPrompt"
              rows="3"
              placeholder="Describe the scene, style, lighting, and mood..."
              class="w-full resize-none border border-neutral-200 rounded-xl bg-neutral-50/80 p-3 text-xs text-neutral-800 leading-relaxed outline-none transition-all dark:border-neutral-700 focus:border-primary-500 dark:bg-neutral-800/40 dark:text-neutral-200 focus:ring-1 focus:ring-primary-500"
            />
          </div>

          <!-- Generation Trigger Bar -->
          <div class="mt-3 flex items-center justify-between gap-3">
            <div class="text-[11px] text-neutral-400">
              Target: <span class="text-neutral-600 font-semibold dark:text-neutral-300">{{ activeProvider ? activeProvider.toUpperCase() : 'NO PROVIDER SELECTED' }}</span>
            </div>

            <button
              type="button"
              :disabled="isGenerating || !activeProvider || activeProvider === 'none'"
              class="flex items-center gap-2 rounded-xl bg-primary-500 px-5 py-2.5 text-xs text-white font-bold shadow-sm transition-all active:scale-98 disabled:cursor-not-allowed hover:bg-primary-600 disabled:opacity-50"
              @click="generatePreviewImage"
            >
              <div
                :class="[
                  isGenerating ? 'i-solar:refresh-bold-duotone animate-spin' : 'i-solar:pallete-2-bold-duotone',
                  'text-base',
                ]"
              />
              <span>{{ isGenerating ? `Generating (${generationElapsedSeconds}s)...` : 'Generate Preview Image' }}</span>
            </button>
          </div>

          <!-- Error Alert Container -->
          <div
            v-if="generationError"
            class="mt-3 flex items-center gap-2 border border-red-500/20 rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400"
          >
            <div class="i-solar:danger-triangle-bold shrink-0 text-base" />
            <span>{{ generationError }}</span>
          </div>
        </div>

        <!-- ================= Live Canvas Display Viewport ================= -->
        <div class="flex flex-col border border-neutral-200 rounded-2xl bg-white p-5 space-y-4 dark:border-neutral-800 dark:bg-neutral-900/50">
          <div class="flex items-center justify-between">
            <h4 class="flex items-center gap-2 text-sm text-neutral-800 font-bold dark:text-neutral-200">
              <div class="i-solar:gallery-round-bold-duotone text-primary-500" />
              Live Studio Canvas
            </h4>

            <div v-if="currentPreviewItem" class="flex items-center gap-2 text-[10px] text-neutral-400">
              <span class="rounded bg-neutral-100 px-1.5 py-0.5 font-mono dark:bg-neutral-800">{{ currentPreviewItem.dimensions }}</span>
              <span class="rounded bg-neutral-100 px-1.5 py-0.5 font-mono dark:bg-neutral-800">{{ currentPreviewItem.duration }}</span>
              <span class="rounded bg-neutral-100 px-1.5 py-0.5 text-primary-500 font-mono dark:bg-neutral-800">{{ currentPreviewItem.provider }}</span>
            </div>
          </div>

          <!-- Main Viewport Canvas -->
          <div class="relative min-h-[320px] w-full flex items-center justify-center overflow-hidden border border-neutral-200/80 rounded-xl bg-neutral-100/60 dark:border-neutral-800/80 dark:bg-neutral-950/40">
            <!-- Loading Overlay -->
            <div
              v-if="isGenerating"
              class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-white/80 backdrop-blur-sm dark:bg-neutral-900/80"
            >
              <div class="i-solar:refresh-bold-duotone animate-spin text-4xl text-primary-500" />
              <div class="text-xs text-neutral-700 font-bold dark:text-neutral-200">
                {{ generationStatusLabel }}
              </div>
              <div class="text-[11px] text-neutral-400 font-mono">
                Elapsed: {{ generationElapsedSeconds }}s
              </div>
            </div>

            <!-- Image Render Surface -->
            <img
              v-if="currentPreviewItem"
              :src="currentPreviewItem.url"
              :alt="currentPreviewItem.prompt"
              class="max-h-[500px] w-full object-contain transition-all"
            >

            <!-- Empty State -->
            <div
              v-else-if="!isGenerating"
              class="flex flex-col items-center justify-center p-8 text-center"
            >
              <div class="i-solar:gallery-wide-bold-duotone text-5xl text-neutral-300 dark:text-neutral-700" />
              <p class="mt-2 text-xs text-neutral-500 font-medium dark:text-neutral-400">
                No preview generated yet
              </p>
              <p class="mt-0.5 max-w-sm text-[11px] text-neutral-400 dark:text-neutral-500">
                Choose a preset inspiration prompt or type in your own description, then click <strong>Generate Preview Image</strong>.
              </p>
            </div>
          </div>

          <!-- Image Action Toolbar -->
          <div v-if="currentPreviewItem" class="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3 dark:border-neutral-800">
            <div class="max-w-[50%] truncate text-[11px] text-neutral-500 dark:text-neutral-400" :title="currentPreviewItem.prompt">
              "{{ currentPreviewItem.prompt }}"
            </div>

            <div class="flex items-center gap-2">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-xl bg-primary-500/10 px-3 py-1.5 text-xs text-primary-600 font-bold transition-all dark:bg-primary-500/20 hover:bg-primary-500 dark:text-primary-300 hover:text-white dark:hover:text-white"
                @click="setAsStageBackground(currentPreviewItem)"
              >
                <div class="i-solar:wallpaper-bold-duotone text-sm" />
                <span>Set as Stage Background</span>
              </button>

              <button
                type="button"
                class="flex items-center gap-1.5 rounded-xl bg-neutral-100 px-3 py-1.5 text-xs text-neutral-700 font-medium transition-colors dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                @click="saveToLibrary(currentPreviewItem)"
              >
                <div class="i-solar:diskette-bold-duotone text-sm" />
                <span>Save to Library</span>
              </button>

              <button
                type="button"
                class="rounded-xl bg-neutral-100 p-2 text-neutral-600 transition-colors dark:bg-neutral-800 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                title="Download Image"
                @click="downloadImage(currentPreviewItem)"
              >
                <div class="i-solar:download-minimalistic-bold-duotone text-base" />
              </button>
            </div>
          </div>
        </div>

        <!-- ================= Session History Strip (Last 6 in memory) ================= -->
        <div v-if="recentGenerations.length > 0" class="border border-neutral-200 rounded-2xl bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900/50">
          <div class="mb-2.5 flex items-center justify-between">
            <span class="text-xs text-neutral-600 font-bold dark:text-neutral-300">
              Session History ({{ recentGenerations.length }} / 6 in memory)
            </span>
            <span class="text-[10px] text-neutral-400">Click thumbnail to inspect</span>
          </div>

          <div class="flex flex-row gap-3 overflow-x-auto pb-1" style="scrollbar-width: thin;">
            <div
              v-for="(item, idx) in recentGenerations"
              :key="item.id"
              :class="[
                'relative h-20 w-20 shrink-0 cursor-pointer overflow-hidden rounded-xl border-2 transition-all',
                activePreviewIndex === idx
                  ? 'border-primary-500 ring-2 ring-primary-500/30 scale-102'
                  : 'border-neutral-200 opacity-70 hover:opacity-100 dark:border-neutral-700',
              ]"
              @click="activePreviewIndex = idx"
            >
              <img :src="item.url" :alt="item.prompt" class="h-full w-full object-cover">
              <span class="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 py-0.5 text-center text-[9px] text-white font-mono">
                {{ item.provider }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.modules.artistry.title
  subtitleKey: settings.title
  stageTransition:
    name: slide
</route>
