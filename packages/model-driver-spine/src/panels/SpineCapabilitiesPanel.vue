<script setup lang="ts">
/**
 * The capabilities panel: what this exact model turned out to be, read from the record the runtime wrote.
 *
 * Read-only by design — everything here is discovery, and discovery belongs to a mount (only the runtime
 * knows what a skeleton carries). Before any window has mounted this model the lists are the import-time
 * guesses; the panel says so instead of pretending the cache is authority. The nine emotion keys are shown
 * against their resolution result (D5: no fabricated names), and `model0.json` facts appear only for
 * Live2D-derived exports that carry the sidecar.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { StoredSpine } from '../storage'

import { Callout, Section } from '@proj-airi/ui'
import { computed, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { EMOTION_ANIMATIONS, EMOTION_KEYS } from '../spine/animations'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredSpine>()
const error = computed(() => undefined as string | undefined)

const catalogueReady = computed(() => (record.value?.animations.length ?? 0) > 0)
const emotionMap = computed(() => EMOTION_KEYS.map(key => ({
  key,
  animation: EMOTION_ANIMATIONS[key],
  resolved: record.value?.resolvedEmotions.includes(key) ?? false,
})))

async function load(): Promise<void> {
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
  }
  catch {
    record.value = undefined
  }
}

onMounted(() => void load())
watch(() => props.modelId, () => void load())
</script>

<template>
  <Section :title="t('model-drivers.spine.capabilities.title')" icon="i-solar:magnifer-zoom-in-bold-duotone" size="sm">
    <div class="flex flex-col gap-4">
      <p class="text-xs text-neutral-500 dark:text-neutral-400">
        {{ t('model-drivers.spine.capabilities.description') }}
      </p>
      <Callout v-if="!record" tone="danger">
        {{ t('model-drivers.spine.error.model-missing', { modelId: props.modelId }) }}
      </Callout>

      <template v-else>
        <Callout v-if="!catalogueReady" tone="info">
          {{ t('model-drivers.spine.capabilities.catalogue-pending') }}
        </Callout>

        <div class="grid grid-cols-2 gap-2 text-xs">
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.version') }}</span>
          <span class="font-mono">{{ record.spineVersion ?? t('model-drivers.spine.capabilities.unknown') }}</span>
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.variant-count') }}</span>
          <span class="font-mono">{{ record.variants.length }}</span>
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.animation-count') }}</span>
          <span class="font-mono">{{ record.animations.length }}</span>
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.skin-count') }}</span>
          <span class="font-mono">{{ record.skins.length }}</span>
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.emotions') }}</span>
          <div class="flex flex-wrap gap-1">
            <span
              v-for="entry in emotionMap"
              :key="entry.key"
              class="rounded px-1.5 py-0.5 text-xs font-mono"
              :class="entry.resolved
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-neutral-500/10 text-neutral-500 line-through'"
              :title="entry.animation"
            >
              {{ entry.key }}
            </span>
          </div>
        </div>

        <div v-if="record.variants.length > 0" class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.variants') }}</span>
          <div class="flex flex-wrap gap-1">
            <span
              v-for="variant in record.variants"
              :key="variant.name"
              class="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs text-sky-700 font-mono dark:text-sky-300"
              :title="`${variant.layout.skeletonPath} · ${variant.premultipliedAlpha ? 'pma' : 'straight'}`"
            >
              {{ variant.name }}
            </span>
          </div>
        </div>

        <div v-if="record.animations.length > 0" class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.animations') }}</span>
          <div class="grid grid-cols-1 max-h-64 gap-x-4 gap-y-0.5 overflow-y-auto text-xs font-mono sm:grid-cols-2">
            <div v-for="animation in record.animations" :key="animation.name" class="flex justify-between gap-2">
              <span class="truncate">{{ animation.name }}</span>
              <span v-if="animation.durationMs !== undefined" class="text-neutral-500">
                {{ (animation.durationMs / 1000).toFixed(2) }}s
              </span>
            </div>
          </div>
        </div>

        <div v-if="record.skins.length > 0" class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.skins') }}</span>
          <div class="flex flex-wrap gap-1">
            <span
              v-for="skin in record.skins"
              :key="skin"
              class="rounded bg-violet-500/15 px-1.5 py-0.5 text-xs text-violet-700 font-mono dark:text-violet-300"
            >
              {{ skin }}
            </span>
          </div>
        </div>

        <div v-if="record.model0" class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.model0') }}</span>
          <div class="grid grid-cols-2 gap-2 text-xs">
            <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.model0-scale') }}</span>
            <span class="font-mono">{{ record.model0.scaleFactor ?? '—' }}</span>
            <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.model0-motions') }}</span>
            <span class="truncate font-mono" :title="record.model0.motionKeys.join(', ')">{{ record.model0.motionKeys.join(', ') || '—' }}</span>
            <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.model0-hitareas') }}</span>
            <span class="truncate font-mono" :title="record.model0.hitAreaNames.join(', ')">{{ record.model0.hitAreaNames.join(', ') || '—' }}</span>
          </div>
        </div>

        <p v-if="error" class="text-xs text-red-600 dark:text-red-400">
          {{ error }}
        </p>
      </template>
    </div>
  </Section>
</template>
