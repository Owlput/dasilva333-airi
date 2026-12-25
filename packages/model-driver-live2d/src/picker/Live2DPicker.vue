<script setup lang="ts">
/**
 * The Live2D model picker (RFC 0002 §11, D-11).
 *
 * A picker is not a panel: it answers "which model — or which profile of which model — should this character use",
 * over the models the driver already holds. It **only selects**, and asks the host when the user wants to add
 * something: every pair it emits is one AIRI already has a record for.
 *
 * The layout is a card grid, because picking is a decision, not a tap:
 *   - every model this driver holds is a card, with its preview as the body and the name and profile count below;
 *   - hovering (or keyboard-focusing) a card reveals that model's metadata, so the grid stays a wall of previews;
 *   - the selected model's profiles sit in a row under the grid;
 *   - bottom right: **Confirm** (emits the pair) and, when the host supplied `requestImport`, **Import model…**
 *     (brings up AIRI's import panel, which returns through the same selection flow).
 *
 * A model is picked in two steps — model, then profile — and nothing is emitted until Confirm. Emitting on the
 * first click would make a browse feel like a commitment and would make the profile this panel offers pointless.
 *
 * That distinction is deliberate and was a correction. A picker that imported a file itself would mint `modelId`
 * and `profileId` in the driver's half — creating a model, a profile and their identities in the background,
 * without the prompt the host opens when a user imports a model. Identity is AIRI's (`Adapter.mintModelId`), the
 * import flow is AIRI's, and the driver's job is to supply the code that reads the format and writes the bytes.
 *
 * So when the picker has nothing imported to offer, it does not open a file dialog in AIRI's name: it takes the
 * files through its own input and passes them to the `requestImport` callback the host gave it, which opens AIRI's
 * import panel and resolves when that panel closes. The committed pair comes back to the picker's caller as a
 * `select`; the picker's own list is re-read by the picker, because syncing is the driver's job (P3-D12).
 *
 * A row shows the model's real thumbnail once a mount has rendered it (`record.preview`, written by
 * `Live2DMount`'s `ensurePreview`, D-8); before that it falls back to a deterministic tone and the model's initial,
 * which is deliberately not a fake image. Rows come from the driver's own storage, so the thumbnail travels with the
 * record rather than through a host cache.
 *
 * The picker obtains its import input two ways: a local file through its own input, and a catalog row through a
 * runtime download (`../catalog`). Both end in the same `requestImport({ files })` call, so a download stores
 * nothing the import flow would not — the bytes reach `model.{modelId}.bytes` only when the user confirms the
 * import AIRI's panel runs.
 */
import type { ModelPickerProps, ModelSelection } from '@proj-airi/stage-renderer-sdk'

import type { DownloadableModel } from '../catalog'
import type { StoredLive2DModel } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { Button } from '@proj-airi/ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { downloadModel, LIVE2D_DOWNLOADABLE_MODELS } from '../catalog'
import { listModelRecords } from '../storage'

const props = defineProps<ModelPickerProps>()

const emit = defineEmits<{
  (event: 'select', selection: ModelSelection): void
  (event: 'cancel'): void
}>()

const { t } = useI18n()

const records = ref<StoredLive2DModel[]>([])
const selectedModelId = ref<string>()
const selectedProfileId = ref<string>()
const error = ref<string>()
const busy = ref(false)
const fileInput = ref<HTMLInputElement>()

/** Per-row download state, keyed by catalog id. Nothing here is persisted — a download is an attempt, not a record. */
interface RowDownload { state: 'downloading' | 'error', percent: number, message?: string }
const downloads = ref<Record<string, RowDownload>>({})
const downloadingId = ref<string>()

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

function selectModel(record: StoredLive2DModel) {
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
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    busy.value = false
  }
}

onMounted(() => {
  void refresh()
})

/**
 * The picker's own input: AIRI's import panel is the place that names and confirms a model, but the files are the
 * driver's to obtain here and hand over, so the panel opens with the input already in hand.
 *
 * The host only promises that the panel closed. Syncing is ours: re-read the catalogue rather than trusting a
 * payload, so the driver's storage stays the single source (P1-D20).
 */
async function onPick(event: Event) {
  const element = event.target as HTMLInputElement
  const picked = Array.from(element.files ?? [])
  element.value = ''
  if (picked.length === 0 || !props.requestImport)
    return
  await props.requestImport({ files: picked })
  await refresh()
}

/**
 * Fetch a catalog row, then hand the file to the host exactly as a picked file would be handed.
 *
 * One row at a time: a second concurrent download would compete for the same import panel. On success the row
 * state clears and the list re-reads — the imported record appears in it, which is the honest "it is in the
 * driver now" signal; on failure the row keeps the message and offers a retry.
 */
async function onDownload(model: DownloadableModel) {
  if (!props.requestImport || downloadingId.value)
    return
  downloadingId.value = model.id
  downloads.value = {
    ...downloads.value,
    [model.id]: { state: 'downloading', percent: 0 },
  }
  try {
    const file = await downloadModel(model, {
      onProgress: (progress) => {
        const row = downloads.value[model.id]
        if (row)
          row.percent = Math.min(100, Math.round(progress.received / progress.total * 100))
      },
    })
    await props.requestImport({
      files: [file],
    })
    const next = { ...downloads.value }
    delete next[model.id]
    downloads.value = next
    await refresh()
  }
  catch (cause) {
    downloads.value = {
      ...downloads.value,
      [model.id]: {
        state: 'error',
        percent: 0,
        message: errorMessageFrom(cause) ?? (String(cause)),
      },
    }
  }
  finally {
    downloadingId.value = undefined
  }
}
</script>

<template>
  <div class="min-h-0 flex flex-1 flex-col gap-3 text-xs">
    <header class="flex shrink-0 flex-wrap items-center gap-2">
      <h2 class="flex-1 font-semibold">
        {{ t('model-drivers.live2d.picker.title') }}
      </h2>
      <Button type="button" size="sm" variant="secondary" @click="emit('cancel')">
        {{ t('model-drivers.live2d.picker.cancel') }}
      </Button>
    </header>

    <div class="min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pr-1">
      <p v-if="error" class="rounded bg-red-500/10 p-2 text-red-300">
        {{ error }}
      </p>

      <p v-if="busy && records.length === 0" class="rounded p-2 text-neutral-400">
        {{ t('model-drivers.live2d.picker.loading') }}
      </p>

      <p v-else-if="records.length === 0" class="rounded p-2 text-neutral-400">
        {{ t('model-drivers.live2d.picker.empty') }}
        <template v-if="props.requestImport">
          {{ t('model-drivers.live2d.picker.empty-import') }}
        </template>
        <template v-else>
          {{ t('model-drivers.live2d.picker.empty-no-import') }}
        </template>
      </p>

      <div v-else class="flex flex-col gap-2">
        <!-- Models as cards. A card is a selection, never a commitment. -->
        <ul class="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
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
                  {{ t('model-drivers.live2d.picker.current') }}
                </span>
              </span>
              <span class="min-w-0 flex flex-col gap-0.5 px-3 py-2.5">
                <span class="truncate text-sm text-neutral-800 font-medium dark:text-neutral-100">{{ record.name }}</span>
                <span class="truncate text-[11px] text-neutral-500">
                  {{ record.profiles.length === 1
                    ? t('model-drivers.live2d.picker.profile-count-one')
                    : t('model-drivers.live2d.picker.profile-count', { count: record.profiles.length }) }}
                  <template v-if="record.authorName"> · {{ record.authorName }}</template>
                </span>
              </span>
            </button>

            <!-- Hover / keyboard focus reveals the details. pointer-events-none keeps the whole card one click target. -->
            <div
              :class="[
                'pointer-events-none absolute inset-0 flex flex-col gap-1 overflow-y-auto rounded-xl p-3',
                'bg-neutral-950 text-[10px] text-neutral-200 opacity-0 transition-opacity duration-150',
                'group-hover:opacity-100 group-focus-within:opacity-100',
              ]"
            >
              <span class="truncate text-xs text-white font-semibold">{{ record.name }}</span>
              <span class="text-neutral-400">
                {{ record.profiles.length === 1
                  ? t('model-drivers.live2d.picker.profile-count-one')
                  : t('model-drivers.live2d.picker.profile-count', { count: record.profiles.length }) }}
                <template v-if="record.authorName"> · {{ t('model-drivers.live2d.picker.by-author', { author: record.authorName }) }}</template>
              </span>
              <dl class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                <dt class="text-neutral-400">
                  {{ t('model-drivers.live2d.picker.meta-model') }}
                </dt>
                <dd class="truncate text-neutral-300 font-mono">
                  {{ record.modelId }}
                </dd>
                <dt class="text-neutral-400">
                  {{ t('model-drivers.live2d.picker.meta-size') }}
                </dt>
                <dd>{{ formatBytes(record.byteSize) }}</dd>
                <dt class="text-neutral-400">
                  {{ t('model-drivers.live2d.picker.meta-imported') }}
                </dt>
                <dd>{{ formatDate(record.importedAt) }}</dd>
                <dt class="text-neutral-400">
                  {{ t('model-drivers.live2d.picker.meta-catalogue') }}
                </dt>
                <dd>
                  {{ t('model-drivers.live2d.picker.meta-catalogue-value', {
                    expressions: record.expressions.length,
                    motions: record.motions.length,
                    hitAreas: record.hitAreas.length,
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
          <span class="text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.live2d.picker.profile-label') }}</span>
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
                {{ t('model-drivers.live2d.picker.profile-in-use') }}
              </span>
            </button>
          </div>
        </section>
      </div>

      <!-- Downloads: cards for models the driver can obtain on request. Storing one is still the import panel's decision. -->
      <section
        v-if="props.requestImport"
        :class="[
          'flex flex-col gap-3',
          'border-t border-neutral-200/70 pt-4',
          'dark:border-neutral-800/60',
        ]"
      >
        <div :class="['flex items-center gap-2 font-semibold', 'text-neutral-600 dark:text-neutral-300']">
          <span class="i-solar:cloud-download-bold-duotone size-5 flex-none" aria-hidden="true" />
          <h3 class="text-sm">
            {{ t('model-drivers.live2d.picker.download-title') }}
          </h3>
        </div>
        <p class="text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.picker.download-hint') }}
        </p>
        <ul class="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 p-0">
          <li
            v-for="model in LIVE2D_DOWNLOADABLE_MODELS"
            :key="model.id"
            :class="[
              'flex flex-col overflow-hidden border border-neutral-200 rounded-xl bg-neutral-100 transition-colors',
              'hover:border-neutral-300 dark:border-neutral-700/60 dark:bg-neutral-800/60 dark:hover:border-neutral-600',
            ]"
          >
            <span class="relative block aspect-square w-full overflow-hidden bg-neutral-200/60 dark:bg-neutral-900/60">
              <span
                class="size-full flex items-center justify-center text-3xl text-white/85"
                :style="previewStyle(model.id)"
              >
                {{ model.name.slice(0, 1).toUpperCase() }}
              </span>
            </span>
            <div class="min-w-0 flex flex-1 flex-col gap-2 px-3 py-2.5">
              <div class="min-w-0 flex flex-col gap-0.5">
                <span class="truncate text-sm text-neutral-800 font-medium dark:text-neutral-100">{{ model.name }}</span>
                <span class="text-[11px] text-neutral-500 dark:text-neutral-400">{{ formatBytes(model.byteSize) }}</span>
              </div>
              <div
                v-if="downloads[model.id]?.message"
                :class="['flex items-start gap-1 text-[10px] text-red-500 dark:text-red-300']"
                :title="downloads[model.id]?.message"
              >
                <span class="i-solar:danger-circle-bold-duotone mt-0.5 size-3.5 flex-none" aria-hidden="true" />
                <span class="line-clamp-2 break-words">{{ t('model-drivers.live2d.picker.download-failed', { message: downloads[model.id]?.message }) }}</span>
              </div>
              <Button
                class="mt-auto"
                size="sm"
                variant="secondary"
                block
                :icon="downloads[model.id]?.state === 'error' ? 'i-solar:refresh-bold-duotone' : 'i-solar:download-bold-duotone'"
                :loading="downloads[model.id]?.state === 'downloading'"
                :disabled="downloadingId !== undefined"
                @click="onDownload(model)"
              >
                <template v-if="downloads[model.id]?.state === 'downloading'">
                  {{ t('model-drivers.live2d.picker.download-progress', { percent: downloads[model.id]?.percent ?? 0 }) }}
                </template>
                <template v-else-if="downloads[model.id]?.state === 'error'">
                  {{ t('model-drivers.live2d.picker.download-retry') }}
                </template>
                <template v-else>
                  {{ t('model-drivers.live2d.picker.download-action') }}
                </template>
              </Button>
            </div>
          </li>
        </ul>
      </section>
    </div>

    <!-- The footer is the picker's whole action surface: import to add, confirm to choose. -->
    <div class="flex shrink-0 items-center justify-end gap-2">
      <Button
        v-if="props.requestImport"
        type="button"
        size="sm"
        variant="secondary"
        @click="fileInput?.click()"
      >
        {{ t('model-drivers.live2d.picker.action-import') }}
      </Button>
      <input
        ref="fileInput"
        type="file"
        accept=".zip,application/zip"
        class="hidden"
        @change="onPick"
      >
      <Button
        type="button"
        size="sm"
        variant="primary"
        :disabled="!selectedProfileId"
        @click="confirm"
      >
        {{ t('model-drivers.live2d.picker.action-confirm') }}
      </Button>
    </div>
  </div>
</template>
