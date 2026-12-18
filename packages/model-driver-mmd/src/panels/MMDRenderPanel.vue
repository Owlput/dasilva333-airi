<script setup lang="ts">
/**
 * The render panel: how this driver draws, for every model it hosts.
 *
 * These are the knobs the legacy settings page kept in AIRI's own settings store (the MMD group of it —
 * see the collision note in `../settings.ts`). They are the renderer's, not AIRI's (P3-D25). Every control
 * writes one key: the live value reaches every window's mount at once and the record is committed when the
 * control settles (P3-D28) — and only knobs the view actually honours ship here. The legacy camera rig
 * (`camera-position`, `cameraDistance`, `followSpeed`, `eyeHeight`, `lookAtTarget`) is absent because this
 * renderer frames the model itself and a gaze cue owns the aim; shipping them dead is the failure mode P3-D25
 * names.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { MMDViewSettings } from '../settings'

import { Button, Callout, FieldCheckbox, FieldRange, SelectTab, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  commitViewSettings,
  DEFAULT_VIEW_SETTINGS,
  MMD_FRAME_CAPS,
  previewViewSettings,
  readViewSettings,
} from '../settings'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const settings = ref<MMDViewSettings>(DEFAULT_VIEW_SETTINGS)
const error = ref<string>()
const canEdit = computed(() => !props.readOnly)

const frameCaps = computed(() => MMD_FRAME_CAPS.map(cap => ({
  value: cap,
  label: cap === 0
    ? t('model-drivers.mmd.render.frame-cap-unlimited')
    : String(cap),
})))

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
const physicsEnabled = computed<boolean>({
  get: () => settings.value.physicsEnabled,
  set: value => void set('physicsEnabled', value),
})
const ikEnabled = computed<boolean>({
  get: () => settings.value.ikEnabled,
  set: value => void set('ikEnabled', value),
})
const grantEnabled = computed<boolean>({
  get: () => settings.value.grantEnabled,
  set: value => void set('grantEnabled', value),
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

function preview<K extends keyof MMDViewSettings>(key: K, value: MMDViewSettings[K]) {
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

async function set<K extends keyof MMDViewSettings>(key: K, value: MMDViewSettings[K]) {
  preview(key, value)
  await commit()
}

/** A continuous slider: every step previews so mounts follow live; the record commits when the drag settles. */
function slider<K extends keyof MMDViewSettings>(key: K) {
  return {
    get: () => settings.value[key],
    set: (value: number) => preview(key, value as MMDViewSettings[K]),
    commit: () => void commit(),
  }
}

const gravity = slider('physicsGravity')
const glow = slider('albedoGlow')
const renderScale = slider('renderScale')
const cameraFov = slider('cameraFov')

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
    :title="t('model-drivers.mmd.panel.render')"
    icon="i-solar:display-bold-duotone"
    :description="t('model-drivers.mmd.render.description')"
  >
    <template #badges>
      <StatusBadge tone="primary" icon="i-solar:bolt-circle-bold-duotone">
        {{ maxFps === 0 ? t('model-drivers.mmd.render.frame-cap-unlimited') : `${maxFps} fps` }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <SettingsGroup
        :title="t('model-drivers.mmd.render.performance')"
        icon="i-solar:gauge-bold-duotone"
      >
        <div class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.mmd.render.frame-cap') }}
          </span>
          <SelectTab v-model="maxFps" :options="frameCaps" size="sm" :disabled="!canEdit" />
          <span class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
            {{ t('model-drivers.mmd.render.frame-cap-hint') }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.render.motion')"
        icon="i-solar:accessibility-bold-duotone"
      >
        <FieldCheckbox
          v-model="autoBlink"
          :label="t('model-drivers.mmd.render.auto-blink')"
          :description="t('model-drivers.mmd.render.auto-blink-hint')"
          :disabled="!canEdit"
        />

        <div class="flex flex-col gap-1">
          <FieldCheckbox
            v-model="mouseTracking"
            :label="t('model-drivers.mmd.render.mouse-tracking')"
            :description="t('model-drivers.mmd.render.mouse-tracking-hint')"
            :disabled="!canEdit"
          />
          <span class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
            {{ t('model-drivers.mmd.render.mouse-tracking-note') }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.render.physics-group')"
        icon="i-solar:atom-bold-duotone"
      >
        <FieldCheckbox
          v-model="physicsEnabled"
          :label="t('model-drivers.mmd.render.physics')"
          :description="t('model-drivers.mmd.render.physics-hint')"
          :disabled="!canEdit"
        />
        <FieldCheckbox
          v-model="ikEnabled"
          :label="t('model-drivers.mmd.render.ik')"
          :description="t('model-drivers.mmd.render.ik-hint')"
          :disabled="!canEdit"
        />
        <FieldCheckbox
          v-model="grantEnabled"
          :label="t('model-drivers.mmd.render.grant')"
          :description="t('model-drivers.mmd.render.grant-hint')"
          :disabled="!canEdit"
        />
        <FieldRange
          :model-value="gravity.get()"
          :min="0"
          :max="980"
          :step="10"
          :format-value="value => value.toFixed(0)"
          :label="t('model-drivers.mmd.render.gravity')"
          :disabled="!canEdit || !physicsEnabled"
          @update:model-value="(value: number) => gravity.set(value)"
          @change="gravity.commit"
        />
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.render.look-group')"
        icon="i-solar:palette-bold-duotone"
      >
        <FieldRange
          :model-value="glow.get()"
          :min="0"
          :max="1"
          :step="0.05"
          :format-value="value => value.toFixed(2)"
          :label="t('model-drivers.mmd.render.albedo-glow')"
          :description="t('model-drivers.mmd.render.albedo-glow-hint')"
          :disabled="!canEdit"
          @update:model-value="(value: number) => glow.set(value)"
          @change="glow.commit"
        />
        <FieldRange
          :model-value="renderScale.get()"
          :min="0.25"
          :max="2"
          :step="0.05"
          :format-value="value => `${value.toFixed(2)}×`"
          :label="t('model-drivers.mmd.render.render-scale')"
          :description="t('model-drivers.mmd.render.render-scale-hint')"
          :disabled="!canEdit"
          @update:model-value="(value: number) => renderScale.set(value)"
          @change="renderScale.commit"
        />
        <FieldRange
          :model-value="cameraFov.get()"
          :min="10"
          :max="120"
          :step="1"
          :format-value="value => `${value.toFixed(0)}°`"
          :label="t('model-drivers.mmd.render.camera-fov')"
          :description="t('model-drivers.mmd.render.camera-fov-hint')"
          :disabled="!canEdit"
          @update:model-value="(value: number) => cameraFov.set(value)"
          @change="cameraFov.commit"
        />
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.mmd.render.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
      <Button size="sm" variant="secondary" :disabled="!canEdit" @click="reset">
        {{ t('model-drivers.mmd.render.reset') }}
      </Button>
    </template>
  </SettingsPanel>
</template>
