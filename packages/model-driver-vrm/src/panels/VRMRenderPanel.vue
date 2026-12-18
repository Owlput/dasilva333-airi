<script setup lang="ts">
/**
 * The render panel: how this driver draws, for every model it hosts.
 *
 * These are the knobs the legacy settings page kept in AIRI's own settings store (the `three`/`vrm` groups).
 * They are the renderer's, not AIRI's (P3-D25). Every control writes one key: the live value reaches every
 * window's mount at once and the record is committed when the control settles (P3-D28) — and only knobs the
 * view actually honours ship here. `followSpeed` from the legacy list is absent because the VRM look-at
 * smoothing is the library's own; shipping it dead is the failure mode P3-D25 names.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { VRMViewSettings } from '../settings'

import { Button, Callout, FieldCheckbox, SelectTab, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  commitViewSettings,
  DEFAULT_VIEW_SETTINGS,
  previewViewSettings,
  readViewSettings,
  VRM_FRAME_CAPS,
} from '../settings'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const settings = ref<VRMViewSettings>(DEFAULT_VIEW_SETTINGS)
const error = ref<string>()
const canEdit = computed(() => !props.readOnly)

const frameCaps = computed(() => VRM_FRAME_CAPS.map(cap => ({
  value: cap,
  label: cap === 0
    ? t('model-drivers.vrm.render.frame-cap-unlimited')
    : String(cap),
})))

/** A discrete control: the value and its record in one step. */
const maxFps = computed<string | number>({
  get: () => settings.value.maxFps,
  set: value => void set('maxFps', Number(value)),
})
const autoBlink = computed<boolean>({
  get: () => settings.value.autoBlink,
  set: value => void set('autoBlink', value),
})
const mouseTracking = computed<boolean>({
  get: () => settings.value.mouseTracking,
  set: value => void set('mouseTracking', value),
})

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

function preview<K extends keyof VRMViewSettings>(key: K, value: VRMViewSettings[K]) {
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

async function set<K extends keyof VRMViewSettings>(key: K, value: VRMViewSettings[K]) {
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
    :title="t('model-drivers.vrm.panel.render')"
    icon="i-solar:display-bold-duotone"
    :description="t('model-drivers.vrm.render.description')"
  >
    <template #badges>
      <StatusBadge tone="primary" icon="i-solar:bolt-circle-bold-duotone">
        {{ maxFps === 0 ? t('model-drivers.vrm.render.frame-cap-unlimited') : `${maxFps} fps` }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <SettingsGroup
        :title="t('model-drivers.vrm.render.performance')"
        icon="i-solar:gauge-bold-duotone"
      >
        <div class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.vrm.render.frame-cap') }}
          </span>
          <SelectTab v-model="maxFps" :options="frameCaps" size="sm" :disabled="!canEdit" />
          <span class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
            {{ t('model-drivers.vrm.render.frame-cap-hint') }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.vrm.render.motion')"
        icon="i-solar:accessibility-bold-duotone"
      >
        <FieldCheckbox
          v-model="autoBlink"
          :label="t('model-drivers.vrm.render.auto-blink')"
          :description="t('model-drivers.vrm.render.auto-blink-hint')"
          :disabled="!canEdit"
        />

        <FieldCheckbox
          v-model="mouseTracking"
          :label="t('model-drivers.vrm.render.mouse-tracking')"
          :description="t('model-drivers.vrm.render.mouse-tracking-hint')"
          :disabled="!canEdit"
        />
        <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
          {{ t('model-drivers.vrm.render.mouse-tracking-note') }}
        </p>
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.vrm.render.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit"
        @click="reset"
      >
        {{ t('model-drivers.vrm.render.reset') }}
      </Button>
    </template>
  </SettingsPanel>
</template>
