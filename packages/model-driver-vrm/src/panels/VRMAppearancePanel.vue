<script setup lang="ts">
/**
 * The appearance panel: the profile body, edited the way the driver stores it (D-9).
 *
 * The VRM body's vocabulary — `scale`, height-relative `offsetX/Y`, `rotationY`, mesh visibility and the
 * resting expression — is VRM's, and AIRI must never learn it. An edit is a **draft** (P3-D29): `input`
 * publishes the live body so every window's mount follows the pointer, and nothing reaches the profile until
 * the user saves. The panel says which of the two states it is in, and it never sends a cue.
 *
 * Offsets are fractions of the model's height rather than pixels: the same body must frame a 1.7 m VRM in a
 * 400 px settings preview and a 1200 px stage identically, which a pixel offset never is.
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { VRMProfileBody } from '../profile'
import type { StoredVRM } from '../storage'

import { Button, Callout, FieldCheckbox, FieldInput, FieldRange, Section, Select } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody } from '../profile'
import { commitProfileBody, previewProfileBody, profileBodyLiveKey, watchProfileBody } from '../storage'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredVRM>()
/** The draft: what the controls show and what every window's mount is drawing. */
const body = ref<VRMProfileBody>({})
/** The profile as it is stored, which is the baseline the draft is compared against. */
const stored = shallowRef<VRMProfileBody>({})
const error = ref<string>()
/** A save or publish that did not land. Reported beside the controls rather than replacing them. */
const notice = ref<string>()
const saved = ref(false)
const saving = ref(false)

const expressions = computed(() => record.value?.expressions ?? [])
const meshes = computed(() => record.value?.meshes ?? [])
const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => !isProfileBodyEqual(body.value, stored.value))

const scale = computed<number>({
  get: () => body.value.scale ?? 1,
  set: value => apply('scale', value),
})
/** The offsets are fractions of model height; the field shows percent to make that legible. */
const offsetX = computed<number>({
  get: () => Math.round((body.value.offsetX ?? 0) * 100),
  set: value => apply('offsetX', value / 100),
})
const offsetY = computed<number>({
  get: () => Math.round((body.value.offsetY ?? 0) * 100),
  set: value => apply('offsetY', value / 100),
})
const rotationY = computed<number>({
  get: () => Math.round(body.value.rotationY ?? 0),
  set: value => apply('rotationY', value),
})
const expression = computed<string | number>({
  get: () => body.value.expression ?? '',
  set: (value) => {
    const key = String(value)
    // The select is editable: a typed key this model does not declare is not an expression (D5 — never a guess).
    if (key !== '' && !expressions.value.some(candidate => candidate.key === key))
      return
    apply('expression', key === '' ? undefined : key)
  },
})

const expressionOptions = computed(() => expressions.value
  .filter(candidate => candidate.key.length > 0)
  .map(candidate => ({ label: candidate.label, value: candidate.key })))

const twoDecimals = (value: number) => value.toFixed(2)
const percent = (value: number) => `${value}%`
const degrees = (value: number) => `${value}°`

/** Mesh visibility, as a getter/setter pair over the body's map. */
function meshVisible(name: string): boolean {
  return body.value.meshVisibility?.[name] !== false
}

function setMeshVisible(name: string, visible: boolean): void {
  const next = { ...(body.value.meshVisibility ?? {}) }
  // Storing the default (visible) as an explicit `true` would grow the record for no information; the view
  // restores any name the body drops, so deleting the key is the honest "default" write.
  if (visible)
    delete next[name]
  else
    next[name] = false
  apply('meshVisibility', Object.keys(next).length > 0 ? next : undefined)
}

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

function liveBody(): VRMProfileBody | undefined {
  if (!props.profileId)
    return undefined
  const value = props.services.sharedValue.get<unknown>(profileBodyLiveKey(props.modelId, props.profileId))
  return value === undefined ? undefined : normalizeProfileBody(value)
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
      error.value = t('model-drivers.vrm.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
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
      notice.value = t('model-drivers.vrm.appearance.profile-gone', { profileId: props.profileId })
      return
    }
    stored.value = written
    saved.value = true
  }
  catch (cause) {
    notice.value = cause instanceof Error ? cause.message : String(cause)
  }
  finally {
    saving.value = false
  }
}

function apply<K extends keyof VRMProfileBody>(key: K, value: VRMProfileBody[K]) {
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
  <Section :title="t('model-drivers.vrm.panel.appearance')" icon="i-solar:user-circle-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />
      <Callout
        v-else-if="!props.profileId"
        theme="primary"
        :label="t('model-drivers.vrm.appearance.no-profile')"
      />

      <template v-else>
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.vrm.appearance.profile') }} <code>{{ props.profileId }}</code>
            <template v-if="isProfileBodyEmpty(body)">
              — {{ t('model-drivers.vrm.appearance.default') }}
            </template>
          </span>
          <span v-if="saved && !dirty" class="text-emerald-600 dark:text-emerald-400">
            {{ t('model-drivers.vrm.appearance.saved') }}
          </span>
        </div>

        <FieldRange
          v-model="scale"
          :min="0.2"
          :max="3"
          :step="0.05"
          :format-value="twoDecimals"
          :label="t('model-drivers.vrm.appearance.scale')"
          :description="t('model-drivers.vrm.appearance.scale-hint')"
          :disabled="!canEdit"
        />

        <div class="grid grid-cols-2 gap-2">
          <FieldRange
            v-model="offsetX"
            :min="-50"
            :max="50"
            :step="1"
            :format-value="percent"
            :label="t('model-drivers.vrm.appearance.offset-x')"
            :disabled="!canEdit"
          />
          <FieldRange
            v-model="offsetY"
            :min="-50"
            :max="50"
            :step="1"
            :format-value="percent"
            :label="t('model-drivers.vrm.appearance.offset-y')"
            :disabled="!canEdit"
          />
        </div>
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.appearance.offset-hint') }}
        </p>

        <FieldRange
          v-model="rotationY"
          :min="-180"
          :max="180"
          :step="1"
          :format-value="degrees"
          :label="t('model-drivers.vrm.appearance.rotation')"
          :description="t('model-drivers.vrm.appearance.rotation-hint')"
          :disabled="!canEdit"
        />

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.vrm.appearance.resting-expression') }}
          </span>
          <Select
            v-model="expression"
            :options="expressionOptions"
            :placeholder="t('model-drivers.vrm.appearance.keep-last-cue')"
            :disabled="!canEdit"
          />
        </div>

        <template v-if="meshes.length > 0">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.vrm.appearance.meshes') }}
          </span>
          <FieldCheckbox
            v-for="mesh in meshes"
            :key="mesh"
            :model-value="meshVisible(mesh)"
            :label="mesh"
            :disabled="!canEdit"
            @update:model-value="(value: boolean) => setMeshVisible(mesh, value)"
          />
        </template>
        <p v-else class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.appearance.no-meshes') }}
        </p>

        <div class="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            :disabled="!canEdit || saving || !dirty"
            @click="save"
          >
            {{ t('model-drivers.vrm.appearance.action-save') }}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            :disabled="!canEdit"
            @click="reset"
          >
            {{ t('model-drivers.vrm.appearance.reset') }}
          </Button>
          <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
            {{ t('model-drivers.vrm.appearance.unsaved') }}
          </span>
        </div>

        <p v-if="notice" class="text-xs text-red-600 dark:text-red-400">
          {{ notice }}
        </p>

        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.vrm.appearance.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
