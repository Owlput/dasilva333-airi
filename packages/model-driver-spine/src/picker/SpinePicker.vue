<script setup lang="ts">
/**
 * The Spine model picker (RFC 0002 §11, D-11).
 *
 * A picker is not a panel: it answers "which model — or which profile of which model — should this character
 * use", over the models the driver already holds. It **only selects**, and asks the host when the user wants
 * to add something; every pair it emits is one AIRI already has a record for. Importing goes through the
 * host's `requestImport` because identity minting is AIRI's, not this component's.
 *
 * Models are cards, one per model: the preview is the card body, the name and counts sit below it, and hovering
 * (or keyboard-focusing) a card reveals the model's full metadata. The selected model's profiles are a row under
 * the grid, so selecting a model never hides the way to pick its profile. A card shows the model's real thumbnail
 * once a mount has rendered it (`record.preview`, written on the mount's first frame, D-8); before that it falls
 * back to a deterministic tone and the model's initial — deliberately not a fake image.
 */
import type { ModelPickerProps, ModelSelection } from '@proj-airi/stage-renderer-sdk'

import type { StoredSpine } from '../storage'

import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { listModelRecords } from '../storage'

const props = defineProps<ModelPickerProps>()

const emit = defineEmits<{
  (event: 'select', selection: ModelSelection): void
  (event: 'cancel'): void
}>()

const { t } = useI18n()

const records = ref<StoredSpine[]>([])
const selectedModelId = ref<string>()
const selectedProfileId = ref<string>()
const error = ref<string>()
const busy = ref(false)

const selectedModel = computed(() => records.value.find(record => record.modelId === selectedModelId.value))

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024)
    return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString()
}

/** A deterministic tone per model, so a placeholder is at least stable and distinguishable between rows. */
function hueOf(modelId: string): number {
  let hash = 0
  for (let index = 0; index < modelId.length; index++)
    hash = (hash * 31 + modelId.charCodeAt(index)) % 360
  return hash
}

function previewStyle(modelId: string) {
  const hue = hueOf(modelId)
  return {
    background: `linear-gradient(135deg, hsl(${hue} 40% 32%), hsl(${(hue + 40) % 360} 45% 16%))`,
  }
}

function isCurrent(modelId: string, profileId: string): boolean {
  return modelId === props.currentModelId && profileId === props.currentProfileId
}

function selectModel(record: StoredSpine) {
  selectedModelId.value = record.modelId
  // Keep the current profile when this is the model the character already uses; otherwise start at its first.
  const current = record.profiles.find(profile => isCurrent(record.modelId, profile.profileId))
  selectedProfileId.value = current?.profileId ?? record.profiles[0]?.profileId
}

function confirm() {
  if (!selectedModel.value || !selectedProfileId.value)
    return
  emit('select', { modelId: selectedModel.value.modelId, profileId: selectedProfileId.value })
}

async function refresh() {
  error.value = undefined
  busy.value = true
  try {
    records.value = await listModelRecords(props.services.storage)

    // Selection survives a refresh where it still exists; otherwise fall back to the current model, then the list.
    if (selectedModelId.value && !records.value.some(record => record.modelId === selectedModelId.value)) {
      selectedModelId.value = undefined
      selectedProfileId.value = undefined
    }
    if (!selectedModelId.value) {
      const current = records.value.find(record => record.modelId === props.currentModelId)
      const fallback = current ?? records.value[0]
      if (fallback)
        selectModel(fallback)
    }
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
  finally {
    busy.value = false
  }
}

onMounted(() => {
  void refresh()
})

async function onPick(event: Event) {
  const element = event.target as HTMLInputElement
  const picked = Array.from(element.files ?? [])
  element.value = ''
  if (picked.length === 0 || !props.requestImport)
    return
  // A loose skeleton+atlas set goes through the same input: `normalizeSpineImportFiles` re-packs it.
  await props.requestImport({ files: picked })
  await refresh()
}
</script>

<template>
  <div class="flex flex-col gap-3 text-xs">
    <header class="flex flex-wrap items-center gap-2">
      <h2 class="flex-1 font-semibold">
        {{ t('model-drivers.spine.picker.title') }}
      </h2>
      <button type="button" class="rounded bg-neutral-800 px-2 py-1" @click="emit('cancel')">
        {{ t('model-drivers.spine.picker.cancel') }}
      </button>
    </header>

    <p v-if="error" class="rounded bg-red-500/10 p-2 text-red-300">
      {{ error }}
    </p>

    <p v-if="busy && records.length === 0" class="rounded p-2 text-neutral-400">
      {{ t('model-drivers.spine.picker.loading') }}
    </p>

    <p v-else-if="records.length === 0" class="rounded p-2 text-neutral-400">
      {{ t('model-drivers.spine.picker.empty') }}
      <template v-if="props.requestImport">
        {{ t('model-drivers.spine.picker.empty-import') }}
      </template>
      <template v-else>
        {{ t('model-drivers.spine.picker.empty-no-import') }}
      </template>
    </p>

    <div v-else class="flex flex-col gap-2">
      <!-- Models as cards. A card is a selection, never a commitment. -->
      <ul class="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
        <li v-for="record in records" :key="record.modelId" class="group relative">
          <button
            type="button"
            :aria-pressed="record.modelId === selectedModelId"
            :class="[
              'w-full flex flex-col overflow-hidden border rounded-xl bg-neutral-100 text-left transition-all duration-200 dark:bg-neutral-800/60',
              record.modelId === selectedModelId
                ? 'border-emerald-400 ring-2 ring-emerald-400/40'
                : 'border-neutral-200 dark:border-neutral-700/60 hover:border-emerald-400/70 hover:ring-2 hover:ring-emerald-500/20',
            ]"
            @click="selectModel(record)"
          >
            <span class="relative block aspect-square w-full overflow-hidden bg-neutral-200/60 dark:bg-neutral-900/60">
              <img
                v-if="record.preview"
                :src="record.preview"
                class="size-full object-contain"
                alt=""
              >
              <span
                v-else
                class="size-full flex items-center justify-center text-3xl text-white/85"
                :style="previewStyle(record.modelId)"
              >
                {{ record.name.slice(0, 1).toUpperCase() }}
              </span>
              <span
                v-if="record.modelId === props.currentModelId"
                class="absolute right-1.5 top-1.5 rounded-full bg-emerald-500/90 px-1.5 py-0.5 text-[10px] text-white font-semibold"
              >
                {{ t('model-drivers.spine.picker.current') }}
              </span>
            </span>
            <span class="min-w-0 flex flex-col gap-0.5 px-2 py-1.5">
              <span class="truncate text-sm text-neutral-800 font-medium dark:text-neutral-100">{{ record.name }}</span>
              <span class="truncate text-[11px] text-neutral-500">
                {{ record.profiles.length === 1
                  ? t('model-drivers.spine.picker.profile-count-one')
                  : t('model-drivers.spine.picker.profile-count', { count: record.profiles.length }) }}
                · {{ t('model-drivers.spine.picker.variant-count', { count: record.variants.length }) }}
              </span>
            </span>
          </button>

          <!-- Hover / keyboard focus reveals the details. pointer-events-none keeps the whole card one click target. -->
          <div
            :class="[
              'pointer-events-none absolute inset-0 flex flex-col gap-1 overflow-y-auto rounded-xl p-2',
              'bg-neutral-950 text-[10px] text-neutral-200 opacity-0 transition-opacity duration-150',
              'group-hover:opacity-100 group-focus-within:opacity-100',
            ]"
          >
            <span class="truncate text-xs text-white font-semibold">{{ record.name }}</span>
            <span class="text-neutral-400">
              {{ record.profiles.length === 1
                ? t('model-drivers.spine.picker.profile-count-one')
                : t('model-drivers.spine.picker.profile-count', { count: record.profiles.length }) }}
              · {{ t('model-drivers.spine.picker.variant-count', { count: record.variants.length }) }}
            </span>
            <dl class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
              <dt class="text-neutral-400">
                {{ t('model-drivers.spine.picker.meta-model') }}
              </dt>
              <dd class="truncate text-neutral-300 font-mono">
                {{ record.modelId }}
              </dd>
              <dt class="text-neutral-400">
                {{ t('model-drivers.spine.picker.meta-size') }}
              </dt>
              <dd>{{ formatBytes(record.byteSize) }}</dd>
              <dt class="text-neutral-400">
                {{ t('model-drivers.spine.picker.meta-imported') }}
              </dt>
              <dd>{{ formatDate(record.importedAt) }}</dd>
              <dt class="text-neutral-400">
                {{ t('model-drivers.spine.picker.meta-version') }}
              </dt>
              <dd>{{ record.spineVersion ?? t('model-drivers.spine.picker.meta-version-unknown') }}</dd>
              <dt class="text-neutral-400">
                {{ t('model-drivers.spine.picker.meta-catalogue') }}
              </dt>
              <dd>
                {{ t('model-drivers.spine.picker.meta-catalogue-value', {
                  animations: record.animations.length,
                  skins: record.skins.length,
                  emotions: record.resolvedEmotions.length,
                }) }}
              </dd>
            </dl>
          </div>
        </li>
      </ul>

      <!-- The selected model's profiles: choosing a model always leaves a way to choose its profile. -->
      <section
        v-if="selectedModel"
        :class="[
          'flex flex-wrap items-center gap-2 border border-neutral-200/70 rounded-lg p-2',
          'dark:border-neutral-700/60',
        ]"
      >
        <span class="text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.picker.profile-label') }}</span>
        <div class="flex flex-wrap gap-1">
          <button
            v-for="profile in selectedModel.profiles"
            :key="profile.profileId"
            type="button"
            :aria-pressed="profile.profileId === selectedProfileId"
            class="border rounded-lg px-2 py-1 text-left transition-colors"
            :class="profile.profileId === selectedProfileId
              ? 'border-emerald-400 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
              : 'border-neutral-200 bg-neutral-100 text-neutral-700 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 hover:bg-neutral-200 dark:hover:bg-neutral-700'"
            @click="selectedProfileId = profile.profileId"
          >
            {{ profile.name }}
            <span v-if="isCurrent(selectedModel.modelId, profile.profileId)" class="text-[10px] text-emerald-600 dark:text-emerald-300">
              {{ t('model-drivers.spine.picker.profile-in-use') }}
            </span>
          </button>
        </div>
      </section>
    </div>

    <!-- The footer is the picker's whole action surface: import to add, confirm to choose. -->
    <div class="flex items-center justify-end gap-2">
      <label
        v-if="props.requestImport"
        class="cursor-pointer rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700"
      >
        {{ t('model-drivers.spine.picker.action-import') }}
        <input
          type="file"
          accept=".zip,.skel,.json,.atlas,.atlas.txt,application/zip"
          multiple
          class="hidden"
          @change="onPick"
        >
      </label>
      <button
        type="button"
        class="rounded bg-emerald-500/20 px-2 py-1 text-emerald-200 disabled:opacity-40"
        :disabled="!selectedProfileId"
        @click="confirm"
      >
        {{ t('model-drivers.spine.picker.action-confirm') }}
      </button>
    </div>

    <p class="text-neutral-500">
      {{ t('model-drivers.spine.picker.footnote') }}
    </p>
  </div>
</template>
