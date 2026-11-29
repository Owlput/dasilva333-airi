<script setup lang="ts">
/**
 * The render panel: how this driver draws, for every model it hosts.
 *
 * These are the knobs the legacy settings page kept in AIRI's own settings store, under its `live2d` key group. They are
 * the renderer's, not AIRI's — the contract says so where it lists what does *not* belong in `HostThemeService`: "every
 * other one (render scale, physics switches, blink/idle flags) belongs to the renderer and lives in
 * `services.storage`". Moving the panel here is what makes that ownership real rather than stated.
 *
 * Every control writes one key. No cue, no mount call: the live value reaches every window's mount at once and the
 * record is committed when the control is released (P3-D28), so this panel works with nothing mounted and the stage
 * follows a drag in another window.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DViewSettings } from '../settings'

import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { commitViewSettings, DEFAULT_VIEW_SETTINGS, LIVE2D_FRAME_CAPS, previewViewSettings, readViewSettings } from '../settings'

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
    settings.value = await readViewSettings(props.services)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

/** Publish a knob to every window now; the record is written by `commit` when the control is released. */
function preview<K extends keyof Live2DViewSettings>(key: K, value: Live2DViewSettings[K]) {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    settings.value = previewViewSettings(props.services, settings.value, { [key]: value })
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function commit() {
  if (!canEdit.value)
    return
  try {
    await commitViewSettings(props.services)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

/** A discrete control: the value and its record in one step. */
async function set<K extends keyof Live2DViewSettings>(key: K, value: Live2DViewSettings[K]) {
  preview(key, value)
  await commit()
}

/**
 * One axis of the eye offset (P3-D31).
 *
 * A number input fires `input` per keystroke and `change` on blur or Enter, which is the two-step rule exactly
 * (P3-D28). A half-typed value (`-`, `1e`) is not a value: it is skipped rather than previewed as `0`, so the field
 * can hold the text the user is still writing instead of being overwritten by the normalized record.
 */
function previewEyeOffset(axis: 'x' | 'y', event: Event) {
  const text = (event.target as HTMLInputElement).value
  const value = Number(text)
  if (text.trim() === '' || !Number.isFinite(value))
    return
  preview('eyeOffset', { ...settings.value.eyeOffset, [axis]: value })
}

async function reset() {
  if (!canEdit.value)
    return
  settings.value = previewViewSettings(props.services, settings.value, { ...DEFAULT_VIEW_SETTINGS })
  await commit()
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
          class="w-full" @input="preview('followSpeed', Number(($event.target as HTMLInputElement).value))" @change="commit()"
        >
        <span class="text-neutral-500">{{ t('model-drivers.live2d.render.follow-speed-hint') }}</span>
      </label>

      <div v-if="settings.mouseTracking" class="grid gap-1">
        <span>{{ t('model-drivers.live2d.render.eye-offset') }}</span>
        <span class="flex items-center gap-2">
          <input
            type="number" step="1" min="-100" max="100"
            :value="settings.eyeOffset.x" :disabled="!canEdit"
            :aria-label="t('model-drivers.live2d.render.eye-offset-x')"
            class="w-20 rounded bg-neutral-800 px-2 py-1"
            @input="previewEyeOffset('x', $event)" @change="commit()"
          >
          <input
            type="number" step="1" min="-100" max="100"
            :value="settings.eyeOffset.y" :disabled="!canEdit"
            :aria-label="t('model-drivers.live2d.render.eye-offset-y')"
            class="w-20 rounded bg-neutral-800 px-2 py-1"
            @input="previewEyeOffset('y', $event)" @change="commit()"
          >
        </span>
        <span class="text-neutral-500">{{ t('model-drivers.live2d.render.eye-offset-hint') }}</span>
      </div>
    </section>

    <button type="button" class="self-start rounded bg-neutral-800 px-2 py-1" :disabled="!canEdit" @click="reset">
      {{ t('model-drivers.live2d.render.reset') }}
    </button>

    <p v-if="props.readOnly" class="text-neutral-500">
      {{ t('model-drivers.live2d.render.read-only') }}
    </p>
  </div>
</template>
