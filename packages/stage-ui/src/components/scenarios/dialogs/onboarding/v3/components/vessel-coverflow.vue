<script setup lang="ts">
import { CoverflowCarousel } from '@proj-airi/ui'
import { ref } from 'vue'

export interface UnifiedVesselItem {
  id: string
  name: string
  format: 'live2d' | 'vrm' | 'spine' | 'mmd'
  formatLabel?: string
  previewUrl: string
  isInstalled: boolean
  author?: string
  sourceSiteName?: string
  sourceSiteUrl?: string
  downloadUrl?: string
  description?: string
  prompt: string
}

defineProps<{
  models: UnifiedVesselItem[]
  modelValue?: string
}>()

const emits = defineEmits<{
  (e: 'update:modelValue', id: string): void
  (e: 'select', model: UnifiedVesselItem): void
}>()

const failedImages = ref<Record<string, boolean>>({})

function onImageError(modelId: string) {
  failedImages.value[modelId] = true
}
</script>

<template>
  <CoverflowCarousel
    :items="models"
    :model-value="modelValue ?? null"
    :max-half-count="3"
    class="h-[280px] sm:h-[310px]"
    aria-label="Avatar selection"
    previous-label="Previous Model"
    next-label="Next Model"
    @update:model-value="emits('update:modelValue', $event)"
    @select="emits('select', $event)"
  >
    <template #empty>
      <div class="h-full flex flex-col items-center justify-center gap-2 p-6 text-neutral-400">
        <div class="i-solar:ghost-bold-duotone text-4xl opacity-40" />
        <div class="text-xs font-semibold">
          No avatars match your active filter
        </div>
      </div>
    </template>

    <template #item="{ item: model, active }">
      <div
        class="relative h-[230px] w-40 flex flex-col items-center justify-end sm:h-[260px] sm:w-48"
        :class="[
          active ? 'hover:scale-102 transition-transform duration-200 cursor-pointer' : '',
        ]"
      >
        <div
          class="pointer-events-none absolute h-3.5 w-3/4 rounded-full blur-[4px] -bottom-1"
          :style="{
            background: 'radial-gradient(ellipse at center, rgba(0, 0, 0, 0.40) 0%, rgba(0, 0, 0, 0) 70%)',
          }"
        />

        <img
          v-if="model.previewUrl && !failedImages[model.id]"
          :src="model.previewUrl"
          :alt="model.name"
          class="pointer-events-none max-h-full max-w-full select-none object-contain drop-shadow-md filter transition-transform duration-300"
          loading="lazy"
          referrerpolicy="no-referrer"
          @error="onImageError(model.id)"
        >

        <div
          v-else
          class="h-44 w-36 flex flex-col items-center justify-center gap-2 rounded-2xl bg-neutral-100/80 p-3 shadow-sm backdrop-blur-sm dark:bg-neutral-800/80"
        >
          <div class="i-solar:user-bold-duotone text-4xl text-neutral-400 opacity-40" />
          <div class="line-clamp-2 text-center text-xs text-neutral-700 font-bold dark:text-neutral-200">
            {{ model.name }}
          </div>
        </div>
      </div>
    </template>

    <template #caption="{ item: centerModel }">
      <div
        v-if="centerModel"
        class="absolute bottom-1 left-1/2 z-40 flex items-center gap-2 border border-neutral-200/80 rounded-full bg-white/95 px-3.5 py-1 shadow-lg backdrop-blur-md transition-all -translate-x-1/2 dark:border-neutral-800 dark:bg-neutral-900/95"
      >
        <span
          :class="[
            'rounded px-1.5 py-0.2 text-[9px] font-bold tracking-wider uppercase',
            centerModel.isInstalled
              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              : 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
          ]"
        >
          {{ centerModel.isInstalled ? 'Local' : 'Community' }}
        </span>

        <span
          :class="[
            'rounded px-1.5 py-0.2 text-[9px] font-bold tracking-wider uppercase',
            centerModel.format === 'live2d'
              ? 'bg-purple-500/15 text-purple-600 dark:text-purple-400'
              : centerModel.format === 'vrm'
                ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                : 'bg-pink-500/15 text-pink-600 dark:text-pink-400',
          ]"
        >
          {{ centerModel.formatLabel || centerModel.format.toUpperCase() }}
        </span>

        <span class="h-1 w-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />

        <span class="max-w-[200px] truncate text-xs text-neutral-900 font-bold dark:text-neutral-100">
          {{ centerModel.name }}
        </span>
      </div>
    </template>
  </CoverflowCarousel>
</template>
