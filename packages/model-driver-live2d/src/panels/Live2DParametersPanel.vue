<script setup lang="ts">
/**
 * The parameters panel: the values the user pinned for one model.
 *
 * The legacy settings page exposed seven CamelCase fields of a global parameter store and replayed them onto whichever
 * model happened to be loaded. Here the model is the axis: overrides are stored per model id, the vocabulary is Cubism's
 * own parameter ids, and a pinned value outlives a model swap only for the model it was pinned on.
 *
 * The named sliders are the ones the legacy "Head & Face" tab offered, because those are the ones a user reaches for;
 * the free-form row below them is what makes "all of a model's parameters" reachable without this driver having to know
 * what a model declares. Anything pinned is written after the motion update every frame (`live2d/pipeline.ts`), so it
 * wins over a motion curve — which is the point of pinning — while the library's own gaze stays additive.
 *
 * Two steps per edit (P3-D28): a slider's `input` publishes the live value and its `change` commits the record, so a
 * drag is one backend write, not one per pixel. A typed value is a draft until it is committed — an empty field is not
 * `0`.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DParameterOverrides } from '../settings'

import { Button, Callout, FieldInput, FieldRange, Input, SettingsGroup, SettingsPanel } from '@proj-airi/ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { commitModelParameters, previewModelParameters, readModelParameters, setModelParameter } from '../settings'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

interface ParameterSlider {
  id: string
  min: number
  max: number
  step: number
  /** What the model does when nothing is pinned, so the slider starts where the face does rather than at the range's edge. */
  fallback: number
  labelKey: string
}

/**
 * The named sliders, with Cubism's own ranges.
 *
 * A range is a hint for the slider, not a clamp: a value outside it is still written as typed, because a model may
 * declare a wider range than the standard one and this driver never decides a model's limits for it.
 */
const SLIDERS: ParameterSlider[] = [
  {
    id: 'ParamAngleX',
    min: -30,
    max: 30,
    step: 0.1,
    fallback: 0,
    labelKey: 'model-drivers.live2d.parameters.angle-x',
  },
  {
    id: 'ParamAngleY',
    min: -30,
    max: 30,
    step: 0.1,
    fallback: 0,
    labelKey: 'model-drivers.live2d.parameters.angle-y',
  },
  {
    id: 'ParamAngleZ',
    min: -30,
    max: 30,
    step: 0.1,
    fallback: 0,
    labelKey: 'model-drivers.live2d.parameters.angle-z',
  },
  {
    id: 'ParamBodyAngleX',
    min: -10,
    max: 10,
    step: 0.1,
    fallback: 0,
    labelKey: 'model-drivers.live2d.parameters.body-angle-x',
  },
  {
    id: 'ParamEyeLOpen',
    min: 0,
    max: 1,
    step: 0.01,
    fallback: 1,
    labelKey: 'model-drivers.live2d.parameters.eye-l-open',
  },
  {
    id: 'ParamEyeROpen',
    min: 0,
    max: 1,
    step: 0.01,
    fallback: 1,
    labelKey: 'model-drivers.live2d.parameters.eye-r-open',
  },
  {
    id: 'ParamMouthOpenY',
    min: 0,
    max: 1,
    step: 0.01,
    fallback: 0,
    labelKey: 'model-drivers.live2d.parameters.mouth-open',
  },
  {
    id: 'ParamCheek',
    min: 0,
    max: 1,
    step: 0.01,
    fallback: 0,
    labelKey: 'model-drivers.live2d.parameters.cheek',
  },
]

const pinned = ref<Live2DParameterOverrides>({})
/**
 * The free-form rows' text, which is not the record.
 *
 * A field is committed on `change`, so what the user is typing lives here until then: binding the record directly
 * would publish a pin per keystroke and write one per keystroke.
 */
const drafts = ref<Record<string, number | undefined>>({})
const error = ref<string>()
const customId = ref('')
const customValue = ref<number | undefined>()
const canEdit = computed(() => !props.readOnly)

/** Everything the user pinned that is not one of the named sliders, so a free-form value stays removable. */
const customEntries = computed(() => Object.entries(pinned.value)
  .filter(([id]) => !SLIDERS.some(slider => slider.id === id))
  .sort(([left], [right]) => left.localeCompare(right)))

const twoDecimals = (value: number) => String(Math.round(value * 100) / 100)

async function load() {
  error.value = undefined
  try {
    pinned.value = await readModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

/** Publish a pin to every window now; the record is written by `commit` when the slider is released. */
function preview(id: string, value: number) {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    pinned.value = previewModelParameters(props.services, props.modelId, { ...pinned.value, [id]: value })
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
    await commitModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

/** A discrete edit — a typed value, a removal, an add — so it publishes and commits in one step. */
async function set(id: string, value: number | undefined) {
  if (!canEdit.value)
    return
  error.value = undefined
  try {
    pinned.value = await setModelParameter(props.services, props.modelId, pinned.value, id, value)
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

/** Commit one free-form row, or put its text back when what is in it is not a number. */
function commitDraft(id: string) {
  const value = drafts.value[id]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    drafts.value[id] = pinned.value[id]
    return
  }
  void set(id, value)
}

async function addCustom() {
  const id = customId.value.trim()
  const value = customValue.value
  if (!id || value === undefined || !Number.isFinite(value))
    return
  await set(id, value)
  customId.value = ''
  customValue.value = undefined
}

async function reset() {
  if (!canEdit.value)
    return
  pinned.value = previewModelParameters(props.services, props.modelId, {})
  await commit()
}

function valueOf(id: string): number {
  return pinned.value[id] ?? SLIDERS.find(slider => slider.id === id)?.fallback ?? 0
}

onMounted(() => {
  void load()
})

watch(() => props.modelId, () => void load())

// Every write replaces the record, so the rows' text follows it.
watch(pinned, (value) => {
  drafts.value = { ...value }
}, { immediate: true })
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.live2d.panel.parameters')"
    icon="i-solar:slider-vertical-bold-duotone"
    :description="t('model-drivers.live2d.parameters.intro', { modelId: props.modelId })"
  >
    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <SettingsGroup
        :title="t('model-drivers.live2d.parameters.controls')"
        icon="i-solar:sliders-bold-duotone"
      >
        <FieldRange
          v-for="slider in SLIDERS"
          :key="slider.id"
          :model-value="valueOf(slider.id)"
          :min="slider.min"
          :max="slider.max"
          :step="slider.step"
          :format-value="twoDecimals"
          :label="t(slider.labelKey)"
          :disabled="!canEdit"
          @update:model-value="value => preview(slider.id, value)"
          @change="commit()"
        />
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.live2d.parameters.other')"
        icon="i-solar:tuning-2-bold-duotone"
      >
        <p v-if="customEntries.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.parameters.other-empty') }}
        </p>

        <div v-for="[id] in customEntries" :key="id" class="flex items-center gap-2">
          <code class="min-w-0 flex-1 truncate rounded-md bg-white px-2 py-1 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300">{{ id }}</code>
          <div class="w-24 shrink-0">
            <Input
              v-model="drafts[id]"
              type="number"
              step="0.1"
              :disabled="!canEdit"
              @change="commitDraft(id)"
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            :disabled="!canEdit"
            @click="set(id, undefined)"
          >
            {{ t('model-drivers.live2d.parameters.remove') }}
          </Button>
        </div>

        <div class="flex flex-wrap items-end gap-2 border-t border-neutral-200/70 pt-3 dark:border-neutral-800/70">
          <div class="min-w-32 flex-1">
            <FieldInput
              v-model="customId"
              placeholder="ParamHairFront"
              :label="t('model-drivers.live2d.parameters.parameter-id')"
              :disabled="!canEdit"
            />
          </div>
          <div class="w-24 shrink-0">
            <FieldInput
              v-model="customValue"
              type="number"
              :step="0.1"
              :label="t('model-drivers.live2d.parameters.value')"
              :disabled="!canEdit"
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            icon="i-solar:add-circle-bold"
            :disabled="!canEdit || customId.trim().length === 0"
            @click="addCustom"
          >
            {{ t('model-drivers.live2d.parameters.add') }}
          </Button>
        </div>
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.live2d.parameters.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit"
        @click="reset"
      >
        {{ t('model-drivers.live2d.parameters.reset') }}
      </Button>
    </template>
  </SettingsPanel>
</template>
