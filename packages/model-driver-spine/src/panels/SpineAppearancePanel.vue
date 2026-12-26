<script setup lang="ts">
/**
 * The appearance panel: the profile body, edited the way the driver stores it (D-9).
 *
 * Placement here is **canvas-buffer pixels** with percent strings available, not scene units: a 2D skeleton
 * is laid out against the canvas it draws into (the legacy `xOffset`/`yOffset` props accepted exactly these
 * two shapes, and percent offsets are how a model stays bottom-anchored across window sizes). The variant and
 * skin selects write the two outfit axes the format actually has; a skin the catalogue does not carry is
 * still accepted as text because the catalogue is cache, not authority — but only after the model loaded
 * once, so the list is real.
 *
 * An edit is a **draft** (P3-D29): `input` publishes the live body so every window's mount follows the
 * slider, and nothing reaches the profile until the user saves. The panel never sends a cue.
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { SpineProfileBody } from '../profile'
import type { StoredSpine } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout, ColorPaletteExtractor, FieldRange, Select, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { isProfileBodyEqual, normalizeProfileBody } from '../profile'
import { commitProfileBody, previewProfileBody, watchProfileBody } from '../storage'
import { loadPanelData } from './model-data'
import { previewSpineColors } from './preview-context'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredSpine>()
/** The draft: what the controls show and what every window's mount is drawing. */
const body = ref<SpineProfileBody>({})
/** The profile as it is stored, which is the baseline the draft is compared against. */
const stored = shallowRef<SpineProfileBody>({})
const error = ref<string>()
const notice = ref<string>()
const saved = ref(false)
const saving = ref(false)

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => !isProfileBodyEqual(body.value, stored.value))
const catalogueReady = computed(() => (record.value?.animations.length ?? 0) > 0)

const offsetX = computed<number>({
  get: () => typeof body.value.offsetX === 'number'
    ? body.value.offsetX
    : 0,
  set: value => setField('offsetX', value),
})
const offsetY = computed<number>({
  get: () => typeof body.value.offsetY === 'number'
    ? body.value.offsetY
    : 0,
  set: value => setField('offsetY', value),
})
const scale = computed<number>({
  get: () => body.value.scale ?? 1,
  set: value => setField('scale', value),
})
const animationSpeed = computed<number>({
  get: () => body.value.animationSpeed ?? 1,
  set: value => setField('animationSpeed', value),
})

const variantOptions = computed(() => [
  {
    value: '',
    label: t('model-drivers.spine.appearance.variant-primary'),
  },
  ...(record.value?.variants.map(variant => ({ value: variant.name, label: variant.name })) ?? []),
])
const variant = computed<string>({
  get: () => body.value.variant ?? '',
  set: value => setField('variant', value === ''
    ? undefined
    : value),
})

const skinOptions = computed(() => [
  {
    value: '',
    label: t('model-drivers.spine.appearance.skin-default'),
  },
  ...(record.value?.skins.map(skin => ({ value: skin, label: skin })) ?? []),
])
const skin = computed<string>({
  get: () => body.value.skin ?? '',
  set: value => setField('skin', value === ''
    ? undefined
    : value),
})

let unwatch: Unsubscribe | undefined
let loading = false

function setField<K extends keyof SpineProfileBody>(key: K, value: SpineProfileBody[K]): void {
  if (!canEdit.value || !props.profileId)
    return
  loading = true
  body.value = { ...body.value, [key]: value }
  previewProfileBody({ storage: props.services.storage, sharedValue: props.services.sharedValue }, props.modelId, props.profileId, body.value)
  queueMicrotask(() => {
    loading = false
  })
}

async function load(): Promise<void> {
  error.value = undefined
  notice.value = undefined
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    if (!data.record) {
      error.value = t('model-drivers.spine.error.model-missing', { modelId: props.modelId })
      return
    }
    body.value = data.body
    stored.value = normalizeProfileBody(data.profile?.body)
    if (body.value.offsetX === undefined && body.value.offsetY === undefined && body.value.scale === undefined)
      publish()
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

/** Publish the untouched defaults so a mount following the live key agrees with what the panel shows (P3-D28). */
function publish(): void {
  if (!props.profileId)
    return
  previewProfileBody({ storage: props.services.storage, sharedValue: props.services.sharedValue }, props.modelId, props.profileId, body.value)
}

async function save(): Promise<void> {
  if (!canEdit.value || !props.profileId || saving.value)
    return
  saving.value = true
  notice.value = undefined
  try {
    const store = { storage: props.services.storage, sharedValue: props.services.sharedValue }
    // `commit` copies the live key into the stored profile; an empty body commits as an empty record, which
    // is the default look, so stored and shown stay identical either way.
    await commitProfileBody(store, props.modelId, props.profileId)
    stored.value = normalizeProfileBody(body.value)
    saved.value = true
    window.setTimeout(() => {
      saved.value = false
    }, 1500)
  }
  catch (cause) {
    notice.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    saving.value = false
  }
}

function reset(): void {
  body.value = normalizeProfileBody(stored.value)
  if (props.profileId)
    previewProfileBody({ storage: props.services.storage, sharedValue: props.services.sharedValue }, props.modelId, props.profileId, body.value)
}

onMounted(() => {
  void load()
  if (props.profileId) {
    unwatch = watchProfileBody(
      { storage: props.services.storage, sharedValue: props.services.sharedValue },
      props.modelId,
      props.profileId,
      (next) => {
        if (loading)
          return
        body.value = next
      },
    )
  }
})

onUnmounted(() => {
  unwatch?.()
  unwatch = undefined
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.spine.panel.appearance')"
    icon="i-solar:user-circle-bold-duotone"
    :description="t('model-drivers.spine.appearance.description')"
  >
    <template v-if="!error" #badges>
      <StatusBadge v-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.spine.appearance.unsaved') }}
      </StatusBadge>
      <StatusBadge v-else-if="saved" tone="success" icon="i-solar:check-circle-bold">
        {{ t('model-drivers.spine.appearance.saved') }}
      </StatusBadge>
      <StatusBadge v-else-if="props.profileId" tone="neutral">
        {{ t('model-drivers.spine.picker.profile-label') }} · {{ props.profileId }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />
    <Callout
      v-else-if="!props.profileId"
      theme="primary"
      :label="t('model-drivers.spine.appearance.no-profile')"
    />

    <template v-else>
      <SettingsGroup
        :title="t('model-drivers.spine.appearance.placement')"
        icon="i-solar:ruler-cross-pen-bold-duotone"
        :description="t('model-drivers.spine.appearance.placement-hint')"
      >
        <div class="flex flex-col gap-3">
          <FieldRange
            v-model="offsetX"
            :min="-500"
            :max="500"
            :step="1"
            :format-value="value => `${value}px`"
            :label="t('model-drivers.spine.appearance.offset-x')"
            :disabled="!canEdit"
          />
          <FieldRange
            v-model="offsetY"
            :min="-500"
            :max="500"
            :step="1"
            :format-value="value => `${value}px`"
            :label="t('model-drivers.spine.appearance.offset-y')"
            :disabled="!canEdit"
          />
        </div>
        <FieldRange
          v-model="scale"
          :min="0.01"
          :max="3"
          :step="0.01"
          :format-value="value => value.toFixed(2)"
          :label="t('model-drivers.spine.appearance.scale')"
          :disabled="!canEdit"
        />
        <FieldRange
          v-model="animationSpeed"
          :min="0.1"
          :max="4"
          :step="0.05"
          :format-value="value => `${value.toFixed(2)}×`"
          :label="t('model-drivers.spine.appearance.speed')"
          :disabled="!canEdit"
        />
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.spine.appearance.outfit')"
        icon="i-solar:palette-bold-duotone"
      >
        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.spine.appearance.variant') }}
          </span>
          <Select v-model="variant" :options="variantOptions" :disabled="!canEdit" />
        </div>
        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.spine.appearance.skin') }}
          </span>
          <Select v-model="skin" :options="skinOptions" :disabled="!canEdit || !catalogueReady" />
          <span v-if="!catalogueReady" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.spine.appearance.catalogue-pending') }}
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.spine.appearance.colors')"
        icon="i-solar:palette-bold-duotone"
      >
        <ColorPaletteExtractor
          :label="t('model-drivers.spine.appearance.extract-colors')"
          :empty-label="t('model-drivers.spine.appearance.colors-empty')"
          :error-label="t('model-drivers.spine.appearance.colors-error')"
          :extract="previewSpineColors"
        />
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.spine.appearance.read-only') }}
      </p>
    </template>

    <template v-if="!error && props.profileId" #footer>
      <Button
        size="sm"
        variant="primary"
        :disabled="!canEdit || saving || !dirty"
        @click="save"
      >
        {{ t('model-drivers.spine.appearance.action-save') }}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit"
        @click="reset"
      >
        {{ t('model-drivers.spine.appearance.reset') }}
      </Button>
      <p v-if="notice" class="w-full text-xs text-red-600 dark:text-red-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
