<script setup lang="ts">
/**
 * The parameters panel: the values the user pinned for one model.
 *
 * The legacy settings page exposed seven CamelCase fields of a global parameter store and replayed them onto whichever
 * model happened to be loaded. Here the model is the axis: overrides are stored per model id, the vocabulary is Cubism's
 * own parameter ids, and a pinned value outlives a model swap only for the model it was pinned on.
 *
 * The seven sliders are the ones the legacy "Head & Face" tab offered, because those are the ones a user reaches for;
 * the free-form row below them is what makes "all of a model's parameters" reachable without this driver having to know
 * what a model declares. Anything pinned is written after the motion update every frame (`live2d/pipeline.ts`), so it
 * wins over a motion curve — which is the point of pinning — while the library's own gaze stays additive.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DParameterOverrides } from '../settings'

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
  { id: 'ParamAngleX', min: -30, max: 30, step: 0.1, fallback: 0, labelKey: 'model-drivers.live2d.parameters.angle-x' },
  { id: 'ParamAngleY', min: -30, max: 30, step: 0.1, fallback: 0, labelKey: 'model-drivers.live2d.parameters.angle-y' },
  { id: 'ParamAngleZ', min: -30, max: 30, step: 0.1, fallback: 0, labelKey: 'model-drivers.live2d.parameters.angle-z' },
  { id: 'ParamBodyAngleX', min: -10, max: 10, step: 0.1, fallback: 0, labelKey: 'model-drivers.live2d.parameters.body-angle-x' },
  { id: 'ParamEyeLOpen', min: 0, max: 1, step: 0.01, fallback: 1, labelKey: 'model-drivers.live2d.parameters.eye-l-open' },
  { id: 'ParamEyeROpen', min: 0, max: 1, step: 0.01, fallback: 1, labelKey: 'model-drivers.live2d.parameters.eye-r-open' },
  { id: 'ParamMouthOpenY', min: 0, max: 1, step: 0.01, fallback: 0, labelKey: 'model-drivers.live2d.parameters.mouth-open' },
  { id: 'ParamCheek', min: 0, max: 1, step: 0.01, fallback: 0, labelKey: 'model-drivers.live2d.parameters.cheek' },
]

const pinned = ref<Live2DParameterOverrides>({})
const error = ref<string>()
const customId = ref('')
const customValue = ref('0')
const canEdit = computed(() => !props.readOnly)

/** Everything the user pinned that is not one of the named sliders, so a free-form value stays removable. */
const customEntries = computed(() => Object.entries(pinned.value)
  .filter(([id]) => !SLIDERS.some(slider => slider.id === id))
  .sort(([left], [right]) => left.localeCompare(right)))

async function load() {
  error.value = undefined
  try {
    pinned.value = await readModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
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
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function commit() {
  if (!canEdit.value)
    return
  try {
    await commitModelParameters(props.services, props.modelId)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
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
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function addCustom() {
  const id = customId.value.trim()
  const value = Number(customValue.value)
  if (!id || !Number.isFinite(value))
    return
  await set(id, value)
  customId.value = ''
  customValue.value = '0'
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
</script>

<template>
  <div class="flex flex-col gap-3 text-xs">
    <p v-if="error" class="rounded bg-red-500/10 p-2 text-red-300">
      {{ error }}
    </p>

    <template v-else>
      <p class="text-neutral-500">
        {{ t('model-drivers.live2d.parameters.intro', { modelId: props.modelId }) }}
      </p>

      <label v-for="slider in SLIDERS" :key="slider.id" class="grid gap-1">
        <span class="flex justify-between gap-2">
          <span>{{ t(slider.labelKey) }}</span>
          <code class="text-neutral-400">{{ valueOf(slider.id) }}</code>
        </span>
        <input
          type="range" :min="slider.min" :max="slider.max" :step="slider.step"
          :value="valueOf(slider.id)" :disabled="!canEdit"
          class="w-full"
          @input="preview(slider.id, Number(($event.target as HTMLInputElement).value))" @change="commit()"
        >
      </label>

      <section class="flex flex-col gap-2 border-t border-neutral-800 pt-3">
        <h3 class="text-neutral-300 font-semibold">
          {{ t('model-drivers.live2d.parameters.other') }}
        </h3>

        <p v-if="customEntries.length === 0" class="text-neutral-500">
          {{ t('model-drivers.live2d.parameters.other-empty') }}
        </p>

        <div v-for="[id, value] in customEntries" :key="id" class="flex items-center justify-between gap-2">
          <code class="text-neutral-300">{{ id }}</code>
          <span class="flex items-center gap-2">
            <input
              type="number" step="0.1" :value="value" :disabled="!canEdit"
              class="w-20 rounded bg-neutral-800 px-2 py-1"
              @change="set(id, Number(($event.target as HTMLInputElement).value))"
            >
            <button type="button" class="rounded bg-neutral-800 px-2 py-1" :disabled="!canEdit" @click="set(id, undefined)">
              {{ t('model-drivers.live2d.parameters.remove') }}
            </button>
          </span>
        </div>

        <div class="flex items-end gap-2">
          <label class="grid flex-1 gap-1">
            <span>{{ t('model-drivers.live2d.parameters.parameter-id') }}</span>
            <input
              v-model="customId" type="text" placeholder="ParamHairFront" :disabled="!canEdit"
              class="rounded bg-neutral-800 px-2 py-1"
            >
          </label>
          <label class="grid w-20 gap-1">
            <span>{{ t('model-drivers.live2d.parameters.value') }}</span>
            <input v-model="customValue" type="number" step="0.1" :disabled="!canEdit" class="rounded bg-neutral-800 px-2 py-1">
          </label>
          <button
            type="button" class="rounded bg-neutral-800 px-2 py-1"
            :disabled="!canEdit || customId.trim().length === 0" @click="addCustom"
          >
            {{ t('model-drivers.live2d.parameters.add') }}
          </button>
        </div>
      </section>

      <button type="button" class="self-start rounded bg-neutral-800 px-2 py-1" :disabled="!canEdit" @click="reset">
        {{ t('model-drivers.live2d.parameters.reset') }}
      </button>

      <p v-if="props.readOnly" class="text-neutral-500">
        {{ t('model-drivers.live2d.parameters.read-only') }}
      </p>
    </template>
  </div>
</template>
