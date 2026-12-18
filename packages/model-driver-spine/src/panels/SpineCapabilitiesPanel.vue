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

import { Callout, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { EMOTION_ANIMATIONS, EMOTION_KEYS } from '../spine/animations'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredSpine>()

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
  <SettingsPanel
    :title="t('model-drivers.spine.panel.capabilities')"
    icon="i-solar:magnifer-zoom-in-bold-duotone"
    :description="t('model-drivers.spine.capabilities.description')"
  >
    <template v-if="record" #badges>
      <StatusBadge tone="primary" icon="i-solar:tag-bold">
        {{ t('model-drivers.spine.capabilities.version') }} {{ record.spineVersion ?? t('model-drivers.spine.capabilities.unknown') }}
      </StatusBadge>
    </template>

    <Callout
      v-if="!record"
      theme="orange"
      :label="t('model-drivers.spine.error.model-missing', { modelId: props.modelId })"
    />

    <template v-else>
      <Callout
        v-if="!catalogueReady"
        theme="primary"
        :label="t('model-drivers.spine.capabilities.catalogue-pending')"
      />

      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div class="flex flex-col gap-0.5 rounded-xl bg-neutral-50/80 px-3 py-2.5 ring-1 ring-neutral-200/65 dark:bg-neutral-950/30 dark:ring-neutral-800/65">
          <span class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.variant-count') }}</span>
          <span class="text-lg text-neutral-800 font-semibold tabular-nums dark:text-neutral-100">{{ record.variants.length }}</span>
        </div>
        <div class="flex flex-col gap-0.5 rounded-xl bg-neutral-50/80 px-3 py-2.5 ring-1 ring-neutral-200/65 dark:bg-neutral-950/30 dark:ring-neutral-800/65">
          <span class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.animation-count') }}</span>
          <span class="text-lg text-neutral-800 font-semibold tabular-nums dark:text-neutral-100">{{ record.animations.length }}</span>
        </div>
        <div class="flex flex-col gap-0.5 rounded-xl bg-neutral-50/80 px-3 py-2.5 ring-1 ring-neutral-200/65 dark:bg-neutral-950/30 dark:ring-neutral-800/65">
          <span class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.skin-count') }}</span>
          <span class="text-lg text-neutral-800 font-semibold tabular-nums dark:text-neutral-100">{{ record.skins.length }}</span>
        </div>
        <div class="flex flex-col gap-0.5 rounded-xl bg-neutral-50/80 px-3 py-2.5 ring-1 ring-neutral-200/65 dark:bg-neutral-950/30 dark:ring-neutral-800/65">
          <span class="text-[11px] text-neutral-500 font-medium dark:text-neutral-400">{{ t('model-drivers.spine.capabilities.emotion-count') }}</span>
          <span class="text-lg text-neutral-800 font-semibold tabular-nums dark:text-neutral-100">{{ record.resolvedEmotions.length }}</span>
        </div>
      </div>

      <SettingsGroup
        :title="t('model-drivers.spine.capabilities.emotions')"
        icon="i-solar:emoji-funny-circle-bold-duotone"
      >
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="entry in emotionMap"
            :key="entry.key"
            class="rounded-md px-2 py-1 text-xs font-mono ring-1"
            :class="entry.resolved
              ? 'bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300'
              : 'bg-neutral-500/5 text-neutral-400 line-through ring-neutral-500/10 dark:text-neutral-500'"
            :title="entry.animation"
          >
            {{ entry.key }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        v-if="record.variants.length > 0"
        :title="t('model-drivers.spine.capabilities.variants')"
        icon="i-solar:gallery-wide-bold-duotone"
      >
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="variant in record.variants"
            :key="variant.name"
            class="rounded-md bg-primary-500/10 px-2 py-1 text-xs text-primary-700 font-mono ring-1 ring-primary-500/20 dark:text-primary-300"
            :title="`${variant.layout.skeletonPath} · ${variant.premultipliedAlpha ? 'pma' : 'straight'}`"
          >
            {{ variant.name }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        v-if="record.animations.length > 0"
        :title="t('model-drivers.spine.capabilities.animations')"
        icon="i-solar:running-round-bold-duotone"
      >
        <div class="grid grid-cols-1 max-h-64 gap-x-4 gap-y-0.5 overflow-y-auto text-xs font-mono sm:grid-cols-2">
          <div v-for="animation in record.animations" :key="animation.name" class="flex justify-between gap-2 rounded px-1.5 py-0.5">
            <span class="truncate">{{ animation.name }}</span>
            <span v-if="animation.durationMs !== undefined" class="text-neutral-500 tabular-nums">
              {{ (animation.durationMs / 1000).toFixed(2) }}s
            </span>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        v-if="record.skins.length > 0"
        :title="t('model-drivers.spine.capabilities.skins')"
        icon="i-solar:palette-bold-duotone"
      >
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="skin in record.skins"
            :key="skin"
            class="rounded-md bg-violet-500/10 px-2 py-1 text-xs text-violet-700 font-mono ring-1 ring-violet-500/20 dark:text-violet-300"
          >
            {{ skin }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        v-if="record.model0"
        :title="t('model-drivers.spine.capabilities.model0')"
        icon="i-solar:document-bold-duotone"
      >
        <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.model0-scale') }}</span>
          <span class="truncate font-mono">{{ record.model0.scaleFactor ?? '—' }}</span>
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.model0-motions') }}</span>
          <span class="truncate font-mono" :title="record.model0.motionKeys.join(', ')">{{ record.model0.motionKeys.join(', ') || '—' }}</span>
          <span class="text-neutral-500">{{ t('model-drivers.spine.capabilities.model0-hitareas') }}</span>
          <span class="truncate font-mono" :title="record.model0.hitAreaNames.join(', ')">{{ record.model0.hitAreaNames.join(', ') || '—' }}</span>
        </div>
      </SettingsGroup>
    </template>
  </SettingsPanel>
</template>
