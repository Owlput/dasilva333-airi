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

import { Button, FieldRange, Section } from '@proj-airi/ui'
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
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
  <Section :title="t('model-drivers.spine.render.title')" icon="i-solar:display-bold-duotone" size="sm">
    <div class="flex flex-col gap-4">
      <p class="text-xs text-neutral-500 dark:text-neutral-400">
        {{ t('model-drivers.spine.render.description') }}
      </p>
      <div class="flex flex-col gap-1">
        <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.render.frame-cap') }}</span>
        <div class="flex flex-wrap gap-1">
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
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.spine.render.frame-cap-hint') }}
        </p>
      </div>

      <label class="flex flex-col gap-1">
        <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.render.scale', { value: settings.renderScale }) }}</span>
        <FieldRange v-model="renderScale" :min="0.25" :max="2" :step="0.05" :disabled="!canEdit" />
      </label>

      <label class="flex flex-col gap-1">
        <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.render.mix', { value: settings.mixDuration }) }}</span>
        <FieldRange v-model="mixDuration" :min="0" :max="3" :step="0.05" :disabled="!canEdit" />
      </label>

      <div class="flex items-center gap-2">
        <Button
          size="sm"
          :disabled="!canEdit || saving || !dirty"
          @click="save"
        >
          {{ t('model-drivers.spine.render.action-save') }}
        </Button>
        <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
          {{ t('model-drivers.spine.render.unsaved') }}
        </span>
      </div>

      <p v-if="notice" class="text-xs text-red-600 dark:text-red-400">
        {{ notice }}
      </p>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.spine.render.read-only') }}
      </p>
    </div>
  </Section>
</template>
