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
 * follows a drag in another window. A discrete control is the pair in one step.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DViewSettings } from '../settings'

import { Button, Callout, FieldCheckbox, FieldRange, SelectTab, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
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
  label: cap === 0
    ? t('model-drivers.live2d.render.frame-cap-unlimited')
    : String(cap),
})))

/** A continuous control: the draft on `input`, the record on release. */
const followSpeed = computed<number>({
  get: () => settings.value.followSpeed,
  set: value => preview('followSpeed', value),
})
const gazeX = computed<number>({
  get: () => settings.value.eyeOffset.x,
  set: value => preview('eyeOffset', { ...settings.value.eyeOffset, x: value }),
})
const gazeY = computed<number>({
  get: () => settings.value.eyeOffset.y,
  set: value => preview('eyeOffset', { ...settings.value.eyeOffset, y: value }),
})

/** A discrete control: the value and its record in one step. */
const maxFps = computed<string | number>({
  get: () => settings.value.maxFps,
  set: value => void set('maxFps', Number(value)),
})
const shadow = computed<boolean>({
  get: () => settings.value.shadow,
  set: value => void set('shadow', value),
})
const autoBlink = computed<boolean>({
  get: () => settings.value.autoBlink,
  set: value => void set('autoBlink', value),
})
const mouseTracking = computed<boolean>({
  get: () => settings.value.mouseTracking,
  set: value => void set('mouseTracking', value),
})

const twoDecimals = (value: number) => value.toFixed(2)
const percent = (value: number) => `${value}%`

async function load() {
  error.value = undefined
  try {
    settings.value = await readViewSettings(props.services)
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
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
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

async function commit() {
  if (!canEdit.value)
    return
  try {
    await commitViewSettings(props.services)
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

/** A discrete control: the value and its record in one step. */
async function set<K extends keyof Live2DViewSettings>(key: K, value: Live2DViewSettings[K]) {
  preview(key, value)
  await commit()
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
  <SettingsPanel
    :title="t('model-drivers.live2d.panel.render')"
    icon="i-solar:display-bold-duotone"
    :description="t('model-drivers.live2d.render.description')"
  >
    <template #badges>
      <StatusBadge tone="primary" icon="i-solar:bolt-circle-bold-duotone">
        {{ maxFps === 0 ? t('model-drivers.live2d.render.frame-cap-unlimited') : `${maxFps} fps` }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <SettingsGroup
        :title="t('model-drivers.live2d.render.performance')"
        icon="i-solar:gauge-bold-duotone"
      >
        <div class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.live2d.render.frame-cap') }}
          </span>
          <SelectTab v-model="maxFps" :options="frameCaps" size="sm" :disabled="!canEdit" />
          <span class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
            {{ t('model-drivers.live2d.render.frame-cap-hint') }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.live2d.render.motion')"
        icon="i-solar:accessibility-bold-duotone"
      >
        <FieldCheckbox
          v-model="shadow"
          :label="t('model-drivers.live2d.render.shadow')"
          :description="t('model-drivers.live2d.render.shadow-hint')"
          :disabled="!canEdit"
        />

        <FieldCheckbox
          v-model="autoBlink"
          :label="t('model-drivers.live2d.render.auto-blink')"
          :description="t('model-drivers.live2d.render.auto-blink-hint')"
          :disabled="!canEdit"
        />

        <FieldCheckbox
          v-model="mouseTracking"
          :label="t('model-drivers.live2d.render.mouse-tracking')"
          :description="t('model-drivers.live2d.render.mouse-tracking-hint')"
          :disabled="!canEdit"
        />

        <div
          v-if="settings.mouseTracking"
          class="flex flex-col gap-3 border-t border-neutral-200/70 pt-3 dark:border-neutral-800/70"
        >
          <FieldRange
            v-model="followSpeed"
            :min="0.01"
            :max="1"
            :step="0.01"
            :format-value="twoDecimals"
            :label="t('model-drivers.live2d.render.follow-speed')"
            :description="t('model-drivers.live2d.render.follow-speed-hint')"
            :disabled="!canEdit"
            @change="commit()"
          />

          <FieldRange
            v-model="gazeX"
            :min="-100"
            :max="100"
            :step="1"
            :format-value="percent"
            :label="t('model-drivers.live2d.render.eye-offset-x')"
            :disabled="!canEdit"
            @change="commit()"
          />

          <FieldRange
            v-model="gazeY"
            :min="-100"
            :max="100"
            :step="1"
            :format-value="percent"
            :label="t('model-drivers.live2d.render.eye-offset-y')"
            :disabled="!canEdit"
            @change="commit()"
          />

          <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
            {{ t('model-drivers.live2d.render.eye-offset-hint') }}
          </p>
        </div>
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.live2d.render.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit"
        @click="reset"
      >
        {{ t('model-drivers.live2d.render.reset') }}
      </Button>
    </template>
  </SettingsPanel>
</template>
