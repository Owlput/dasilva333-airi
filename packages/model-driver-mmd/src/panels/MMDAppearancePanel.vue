<script setup lang="ts">
/**
 * The appearance panel: the profile body, edited the way the driver stores it (D-9).
 *
 * The MMD body's vocabulary — scene-unit `scale`/`offsetX/Y` (the group transform legacy placement lived on),
 * `rotationY` in degrees, per-material opacity, morph→slot overrides and the idle motion — is MMD's, and AIRI
 * must never learn it. An edit is a **draft** (P3-D29): `input` publishes the live body so every window's
 * mount follows the slider, and nothing reaches the profile until the user saves. The panel says which of the
 * two states it is in, and it never sends a cue.
 *
 * Offsets are scene units, not percents: MMD models sit on a ground plane whose unit the format fixes
 * (10 cm), and the legacy placement keys were raw numbers — the same body must place the model identically in
 * a 400 px preview and a 1200 px stage because the camera, not the panel, adapts.
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { MMDProfileBody } from '../profile'
import type { StoredMMD } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout, ColorPaletteExtractor, FieldRange, Select, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody } from '../profile'
import { commitProfileBody, previewProfileBody, profileBodyLiveKey, watchProfileBody } from '../storage'
import { loadPanelData } from './model-data'
import { previewMMDColors } from './preview-context'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredMMD>()
/** The draft: what the controls show and what every window's mount is drawing. */
const body = ref<MMDProfileBody>({})
/** The profile as it is stored, which is the baseline the draft is compared against. */
const stored = shallowRef<MMDProfileBody>({})
const error = ref<string>()
/** A save that did not land. Reported beside the controls rather than replacing them. */
const notice = ref<string>()
const saved = ref(false)
const saving = ref(false)

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => !isProfileBodyEqual(body.value, stored.value))
const materials = computed(() => record.value?.materials ?? [])
const rawMorphs = computed(() => record.value?.morphs.map(morph => morph.name) ?? [])
const slots = computed(() => record.value?.resolvedSlots ?? [])
const motions = computed(() => record.value?.motions.map(motion => motion.label) ?? [])

const scale = computed<number>({
  get: () => body.value.scale ?? 0.1,
  set: value => apply('scale', value),
})
const offsetX = computed<number>({
  get: () => body.value.offsetX ?? 0,
  set: value => apply('offsetX', value),
})
const offsetY = computed<number>({
  get: () => body.value.offsetY ?? 0,
  set: value => apply('offsetY', value),
})
const rotationY = computed<number>({
  get: () => Math.round(body.value.rotationY ?? 0),
  set: value => apply('rotationY', value),
})
const expression = computed<string | number>({
  get: () => body.value.expression ?? '',
  set: (value) => {
    const key = String(value)
    // The select is editable: a typed key this model did not resolve is not an expression (D5 — never a guess).
    if (key !== '' && !slots.value.includes(key))
      return
    apply('expression', key === ''
      ? undefined
      : key)
  },
})
const idleMotion = computed<string | number>({
  get: () => body.value.idleMotion ?? '',
  set: (value) => {
    const key = String(value)
    if (key !== '' && !motions.value.includes(key))
      return
    apply('idleMotion', key === ''
      ? undefined
      : key)
  },
})

const expressionOptions = computed(() => slots.value.map(slot => ({ label: slot, value: slot })))
const motionOptions = computed(() => motions.value.map(name => ({ label: name, value: name })))

const twoDecimals = (value: number) => value.toFixed(2)
const oneDecimal = (value: number) => value.toFixed(1)
const percent = (value: number) => `${value}%`
const degrees = (value: number) => `${value}°`

/** Per-material opacity: 1 is the authored look, so an entry at 1 is deleted rather than stored. */
function materialOpacity(name: string): number {
  return Math.round((body.value.materialOpacity?.[name] ?? 1) * 100)
}

function setMaterialOpacity(name: string, percentValue: number): void {
  const next = { ...body.value.materialOpacity }
  const opacity = Math.min(1, Math.max(0, percentValue / 100))
  if (opacity >= 1)
    delete next[name]
  else
    next[name] = opacity
  apply('materialOpacity', Object.keys(next).length > 0
    ? next
    : undefined)
}

/** A slot's explicit morph override; absent means the candidate table (legacy list order) decides. */
function slotOverride(slot: string): string | number {
  return body.value.morphOverrides?.[slot] ?? ''
}

function setSlotOverride(slot: string, value: string | number): void {
  const name = String(value)
  const next = { ...body.value.morphOverrides }
  if (name === '')
    delete next[slot]
  else
    next[slot] = name
  apply('morphOverrides', Object.keys(next).length > 0
    ? next
    : undefined)
}

const slotOverrideOptions = computed(() => [
  {
    label: t('model-drivers.mmd.appearance.override-auto'),
    value: '',
  },
  ...rawMorphs.value.map(name => ({ label: name, value: name })),
])

let unwatchLive: Unsubscribe | undefined

function bindLive(): void {
  unwatchLive?.()
  unwatchLive = undefined
  if (!props.profileId)
    return
  unwatchLive = watchProfileBody(props.services, props.modelId, props.profileId, (value) => {
    body.value = value
    saved.value = false
  })
  // The panel may open after the last write while another window is still holding a draft; ask for it
  // explicitly. The request retransmits what the holders have, so it cannot overwrite a newer draft (P3-D27).
  props.services.sharedValue.sync(profileBodyLiveKey(props.modelId, props.profileId))
}

function liveBody(): MMDProfileBody | undefined {
  if (!props.profileId)
    return undefined
  const value = props.services.sharedValue.get<unknown>(profileBodyLiveKey(props.modelId, props.profileId))
  return value === undefined
    ? undefined
    : normalizeProfileBody(value)
}

async function load() {
  error.value = undefined
  notice.value = undefined
  saved.value = false
  bindLive()
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    stored.value = normalizeProfileBody(data.profile?.body)
    // Read the live body again rather than trusting the snapshot: a write during the await was already
    // delivered to `body` by the subscription, and this assignment must not put an older value back over it.
    body.value = liveBody() ?? data.body
    if (!data.record)
      error.value = t('model-drivers.mmd.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

function publish() {
  if (!canEdit.value || !props.profileId)
    return
  notice.value = undefined
  try {
    previewProfileBody(props.services, props.modelId, props.profileId, body.value)
  }
  catch (cause) {
    notice.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

async function save() {
  if (!canEdit.value || !props.profileId || saving.value)
    return
  saving.value = true
  notice.value = undefined
  try {
    const written = await commitProfileBody(props.services, props.modelId, props.profileId)
    if (!written) {
      notice.value = t('model-drivers.mmd.appearance.profile-gone', { profileId: props.profileId })
      return
    }
    stored.value = written
    saved.value = true
  }
  catch (cause) {
    notice.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    saving.value = false
  }
}

function apply<K extends keyof MMDProfileBody>(key: K, value: MMDProfileBody[K]) {
  body.value = { ...body.value, [key]: value }
  saved.value = false
  publish()
}

function reset() {
  body.value = {}
  saved.value = false
  publish()
}

onMounted(() => {
  void load()
})

onUnmounted(() => {
  unwatchLive?.()
  unwatchLive = undefined
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.mmd.panel.appearance')"
    icon="i-solar:user-circle-bold-duotone"
    :description="t('model-drivers.mmd.appearance.description')"
  >
    <template v-if="props.profileId" #badges>
      <StatusBadge v-if="saved && !dirty" tone="success" icon="i-solar:check-circle-bold">
        {{ t('model-drivers.mmd.appearance.saved') }}
      </StatusBadge>
      <StatusBadge v-else-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.mmd.appearance.unsaved') }}
      </StatusBadge>
      <StatusBadge v-else tone="neutral">
        {{ t('model-drivers.mmd.appearance.profile') }} · {{ props.profileId }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />
    <Callout
      v-else-if="!props.profileId"
      theme="primary"
      :label="t('model-drivers.mmd.appearance.no-profile')"
    />

    <template v-else>
      <div
        v-if="isProfileBodyEmpty(body)"
        class="flex items-center gap-2 rounded-lg bg-primary-500/5 px-3 py-2 text-xs text-primary-700 ring-1 ring-primary-500/15 dark:text-primary-300"
      >
        <div class="i-solar:magic-stick-3-bold-duotone shrink-0 text-sm" />
        {{ t('model-drivers.mmd.appearance.default') }}
      </div>

      <SettingsGroup
        :title="t('model-drivers.mmd.appearance.placement')"
        icon="i-solar:ruler-cross-pen-bold-duotone"
      >
        <FieldRange
          v-model="scale"
          :min="0.01"
          :max="1"
          :step="0.01"
          :format-value="twoDecimals"
          :label="t('model-drivers.mmd.appearance.scale')"
          :description="t('model-drivers.mmd.appearance.scale-hint')"
          :disabled="!canEdit"
        />

        <div class="flex flex-col gap-3">
          <FieldRange
            v-model="offsetX"
            :min="-20"
            :max="20"
            :step="0.1"
            :format-value="oneDecimal"
            :label="t('model-drivers.mmd.appearance.offset-x')"
            :disabled="!canEdit"
          />
          <FieldRange
            v-model="offsetY"
            :min="-20"
            :max="20"
            :step="0.1"
            :format-value="oneDecimal"
            :label="t('model-drivers.mmd.appearance.offset-y')"
            :disabled="!canEdit"
          />
        </div>
        <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
          {{ t('model-drivers.mmd.appearance.offset-hint') }}
        </p>

        <FieldRange
          v-model="rotationY"
          :min="-180"
          :max="180"
          :step="1"
          :format-value="degrees"
          :label="t('model-drivers.mmd.appearance.rotation')"
          :description="t('model-drivers.mmd.appearance.rotation-hint')"
          :disabled="!canEdit"
        />
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.appearance.expression-and-motion')"
        icon="i-solar:emoji-funny-circle-bold-duotone"
      >
        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.mmd.appearance.resting-expression') }}
          </span>
          <Select
            v-model="expression"
            :options="expressionOptions"
            :placeholder="t('model-drivers.mmd.appearance.keep-last-cue')"
            :disabled="!canEdit"
          />
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-medium dark:text-neutral-300">
            {{ t('model-drivers.mmd.appearance.idle-motion') }}
          </span>
          <Select
            v-model="idleMotion"
            :options="motionOptions"
            :placeholder="t('model-drivers.mmd.appearance.idle-motion-none')"
            :disabled="!canEdit || motions.length === 0"
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.appearance.materials')"
        icon="i-solar:palette-bold-duotone"
      >
        <template v-if="materials.length > 0">
          <FieldRange
            v-for="material in materials"
            :key="material"
            :model-value="materialOpacity(material)"
            :min="0"
            :max="100"
            :step="5"
            :format-value="percent"
            :label="material"
            :disabled="!canEdit"
            @update:model-value="(value: number) => setMaterialOpacity(material, value)"
          />
        </template>
        <p v-else class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.appearance.no-materials') }}
        </p>
      </SettingsGroup>

      <SettingsGroup
        v-if="slots.length > 0 && rawMorphs.length > 0"
        :title="t('model-drivers.mmd.appearance.overrides')"
        icon="i-solar:tuning-square-bold-duotone"
      >
        <div v-for="slot in slots" :key="slot" class="flex items-center gap-2">
          <span class="w-24 shrink-0 truncate text-xs text-neutral-500 dark:text-neutral-400" :title="slot">{{ slot }}</span>
          <Select
            class="min-w-0 flex-1"
            :model-value="slotOverride(slot)"
            :options="slotOverrideOptions"
            :disabled="!canEdit"
            @update:model-value="(value: string | number | undefined) => setSlotOverride(slot, value ?? '')"
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.appearance.colors')"
        icon="i-solar:palette-bold-duotone"
      >
        <ColorPaletteExtractor
          :label="t('model-drivers.mmd.appearance.extract-colors')"
          :empty-label="t('model-drivers.mmd.appearance.colors-empty')"
          :error-label="t('model-drivers.mmd.appearance.colors-error')"
          :extract="previewMMDColors"
        />
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.mmd.appearance.read-only') }}
      </p>
    </template>

    <template v-if="props.profileId && !error" #footer>
      <Button
        size="sm"
        variant="primary"
        :disabled="!canEdit || saving || !dirty"
        @click="save"
      >
        {{ t('model-drivers.mmd.appearance.action-save') }}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit"
        @click="reset"
      >
        {{ t('model-drivers.mmd.appearance.reset') }}
      </Button>
      <p v-if="notice" class="w-full text-xs text-red-600 dark:text-red-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
