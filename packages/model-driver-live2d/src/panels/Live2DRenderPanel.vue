<script setup lang="ts">
/**
 * The render panel: how this driver draws, for every model it hosts.
 *
 * These are the knobs the legacy settings page kept in AIRI's own settings store, under its `live2d` key group. They are
 * the renderer's, not AIRI's — the contract says so where it lists what does *not* belong in `HostThemeService`: "every
 * other one (render scale, physics switches, blink/idle flags) belongs to the renderer and lives in
 * `services.storage`". Moving the panel here is what makes that ownership real rather than stated.
 *
 * Every control writes one key and is done. No cue, no mount call: a live mount watches the same record and applies it,
 * so this panel works with nothing mounted and reaches a stage in another window when something is.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DViewSettings } from '../settings'

import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { DEFAULT_VIEW_SETTINGS, LIVE2D_FRAME_CAPS, readViewSettings, writeViewSettings } from '../settings'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const settings = ref<Live2DViewSettings>(DEFAULT_VIEW_SETTINGS)
const error = ref<string>()
const canEdit = computed(() => !props.readOnly)

const frameCaps = computed(() => LIVE2D_FRAME_CAPS.map(cap => ({
  value: cap,
  label: cap === 0 ? t('model-drivers.live2d.render.frame-cap-unlimited') : String(cap),
})))

async function load() {
  error.value = undefined
  try {
    settings.value = await readViewSettings(props.services.storage)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function set<K extends keyof Live2DViewSettings>(key: K, value: Live2DViewSettings[K]) {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    settings.value = await writeViewSettings(props.services.storage, { [key]: value })
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function reset() {
  await set('shadow', DEFAULT_VIEW_SETTINGS.shadow)
  await set('autoBlink', DEFAULT_VIEW_SETTINGS.autoBlink)
  await set('mouseTracking', DEFAULT_VIEW_SETTINGS.mouseTracking)
  await set('followSpeed', DEFAULT_VIEW_SETTINGS.followSpeed)
  await set('maxFps', DEFAULT_VIEW_SETTINGS.maxFps)
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="flex flex-col gap-4 text-xs">
    <p v-if="error" class="rounded bg-red-500/10 p-2 text-red-300">
      {{ error }}
    </p>

    <label class="grid gap-1">
      <span class="text-neutral-400">{{ t('model-drivers.live2d.render.frame-cap') }}</span>
      <span class="flex flex-wrap gap-1">
        <button
          v-for="cap in frameCaps" :key="cap.value" type="button"
          class="rounded px-2 py-1"
          :class="settings.maxFps === cap.value ? 'bg-neutral-700 text-white' : 'bg-neutral-800/60 text-neutral-300'"
          :disabled="!canEdit"
          @click="set('maxFps', cap.value)"
        >
          {{ cap.label }}
        </button>
      </span>
      <span class="text-neutral-500">{{ t('model-drivers.live2d.render.frame-cap-hint') }}</span>
    </label>

    <section class="flex flex-col gap-2 border-t border-neutral-800 pt-3">
      <label class="flex items-center justify-between gap-2">
        <span>
          {{ t('model-drivers.live2d.render.shadow') }}
          <span class="block text-neutral-500">{{ t('model-drivers.live2d.render.shadow-hint') }}</span>
        </span>
        <input
          type="checkbox" :checked="settings.shadow" :disabled="!canEdit"
          @change="set('shadow', ($event.target as HTMLInputElement).checked)"
        >
      </label>

      <label class="flex items-center justify-between gap-2">
        <span>
          {{ t('model-drivers.live2d.render.auto-blink') }}
          <span class="block text-neutral-500">{{ t('model-drivers.live2d.render.auto-blink-hint') }}</span>
        </span>
        <input
          type="checkbox" :checked="settings.autoBlink" :disabled="!canEdit"
          @change="set('autoBlink', ($event.target as HTMLInputElement).checked)"
        >
      </label>

      <label class="flex items-center justify-between gap-2">
        <span>
          {{ t('model-drivers.live2d.render.mouse-tracking') }}
          <span class="block text-neutral-500">{{ t('model-drivers.live2d.render.mouse-tracking-hint') }}</span>
        </span>
        <input
          type="checkbox" :checked="settings.mouseTracking" :disabled="!canEdit"
          @change="set('mouseTracking', ($event.target as HTMLInputElement).checked)"
        >
      </label>

      <label v-if="settings.mouseTracking" class="grid gap-1">
        <span class="flex justify-between">
          <span>{{ t('model-drivers.live2d.render.follow-speed') }}</span>
          <code>{{ settings.followSpeed.toFixed(2) }}</code>
        </span>
        <input
          type="range" min="0.01" max="1" step="0.01" :value="settings.followSpeed" :disabled="!canEdit"
          class="w-full" @input="set('followSpeed', Number(($event.target as HTMLInputElement).value))"
        >
        <span class="text-neutral-500">{{ t('model-drivers.live2d.render.follow-speed-hint') }}</span>
      </label>
    </section>

    <button type="button" class="self-start rounded bg-neutral-800 px-2 py-1" :disabled="!canEdit" @click="reset">
      {{ t('model-drivers.live2d.render.reset') }}
    </button>

    <p v-if="props.readOnly" class="text-neutral-500">
      {{ t('model-drivers.live2d.render.read-only') }}
    </p>
  </div>
</template>
