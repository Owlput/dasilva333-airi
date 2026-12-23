<script setup lang="ts">
/**
 * The render panel: the view knobs, drafted the same way profiles are (P3-D27).
 *
 * `input` publishes live settings so every window's mount follows the slider, `Save` copies the live record
 * into driver storage; caps are discrete clicks that write through immediately because a frame cap has no
 * in-between state worth previewing. Nothing here re-renders geometry: the renderer watches the same live key
 * and applies as it arrives.
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { SpineViewSettings } from '../settings'

import { errorMessageFrom } from '@moeru/std'
import { Button, FieldRange, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  commitViewSettings,
  DEFAULT_VIEW_SETTINGS,
  normalizeViewSettings,
  previewViewSettings,
  readViewSettings,
  SPINE_FRAME_CAPS,
  VIEW_SETTINGS_KEY,
  watchViewSettings,
  writeViewSettings,
} from '../settings'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const settings = ref<SpineViewSettings>({ ...DEFAULT_VIEW_SETTINGS })
const saved = ref<SpineViewSettings>({ ...DEFAULT_VIEW_SETTINGS })
const notice = ref<string>()
const saving = ref(false)

const canEdit = computed(() => !props.readOnly)
const dirty = computed(() => settings.value.maxFps !== saved.value.maxFps
  || settings.value.renderScale !== saved.value.renderScale
  || settings.value.mixDuration !== saved.value.mixDuration)

let unwatch: Unsubscribe | undefined
let publishing = false

function preview(patch: Partial<SpineViewSettings>): void {
  if (!canEdit.value)
    return
  publishing = true
  settings.value = previewViewSettings({ storage: props.services.storage, sharedValue: props.services.sharedValue }, settings.value, patch)
  queueMicrotask(() => {
    publishing = false
  })
}

const renderScale = computed<number>({
  get: () => settings.value.renderScale,
  set: value => preview({ renderScale: value }),
})
const mixDuration = computed<number>({
  get: () => settings.value.mixDuration,
  set: value => preview({ mixDuration: value }),
})

async function pickCap(cap: number): Promise<void> {
  if (!canEdit.value)
    return
  const store = { storage: props.services.storage, sharedValue: props.services.sharedValue }
  settings.value = await writeViewSettings(store, settings.value, { maxFps: cap })
  saved.value = { ...settings.value }
}

async function load(): Promise<void> {
  const store = { storage: props.services.storage, sharedValue: props.services.sharedValue }
  // The controls follow the live record (another window may be mid-drag, P3-D28); `dirty` compares against
  // what is *persisted*, so an open drag elsewhere does not silently mark this panel uncommitted-on-arrival.
  settings.value = await readViewSettings(store)
  saved.value = normalizeViewSettings(await store.storage.get<unknown>(VIEW_SETTINGS_KEY))
}

async function save(): Promise<void> {
  if (!canEdit.value || saving.value)
    return
  saving.value = true
  notice.value = undefined
  try {
    const store = { storage: props.services.storage, sharedValue: props.services.sharedValue }
    await commitViewSettings(store)
    saved.value = { ...settings.value }
  }
  catch (cause) {
    notice.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    saving.value = false
  }
}

onMounted(() => {
  void load()
  unwatch = watchViewSettings(
    { storage: props.services.storage, sharedValue: props.services.sharedValue },
    (next) => {
      if (publishing)
        return
      settings.value = next
    },
  )
})

onUnmounted(() => {
  unwatch?.()
  unwatch = undefined
})
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.spine.panel.render')"
    icon="i-solar:display-bold-duotone"
    :description="t('model-drivers.spine.render.description')"
  >
    <template #badges>
      <StatusBadge tone="primary" icon="i-solar:bolt-circle-bold-duotone">
        {{ settings.maxFps === 0 ? t('model-drivers.spine.render.frame-cap-unlimited') : `${settings.maxFps} fps` }}
      </StatusBadge>
      <StatusBadge v-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.spine.render.unsaved') }}
      </StatusBadge>
    </template>

    <SettingsGroup
      :title="t('model-drivers.spine.render.performance')"
      icon="i-solar:gauge-bold-duotone"
      :description="t('model-drivers.spine.render.frame-cap-hint')"
    >
      <div class="flex flex-col gap-1.5">
        <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
          {{ t('model-drivers.spine.render.frame-cap') }}
        </span>
        <div class="flex flex-wrap gap-1.5">
          <Button
            v-for="cap in SPINE_FRAME_CAPS"
            :key="cap"
            size="sm"
            :variant="settings.maxFps === cap ? 'primary' : 'secondary'"
            :disabled="!canEdit"
            @click="pickCap(cap)"
          >
            {{ cap === 0 ? t('model-drivers.spine.render.frame-cap-unlimited') : `${cap}` }}
          </Button>
        </div>
      </div>
    </SettingsGroup>

    <SettingsGroup
      :title="t('model-drivers.spine.render.quality')"
      icon="i-solar:sliders-bold-duotone"
    >
      <FieldRange
        v-model="renderScale"
        :min="0.25"
        :max="2"
        :step="0.05"
        :format-value="value => `${value.toFixed(2)}×`"
        :label="t('model-drivers.spine.render.scale-label')"
        :disabled="!canEdit"
      />

      <FieldRange
        v-model="mixDuration"
        :min="0"
        :max="3"
        :step="0.05"
        :format-value="value => `${value.toFixed(2)}s`"
        :label="t('model-drivers.spine.render.mix-label')"
        :disabled="!canEdit"
      />
    </SettingsGroup>

    <p v-if="props.readOnly" class="text-xs text-neutral-500">
      {{ t('model-drivers.spine.render.read-only') }}
    </p>

    <template #footer>
      <Button
        size="sm"
        variant="primary"
        :disabled="!canEdit || saving || !dirty"
        @click="save"
      >
        {{ t('model-drivers.spine.render.action-save') }}
      </Button>
      <p v-if="notice" class="w-full text-xs text-red-600 dark:text-red-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
