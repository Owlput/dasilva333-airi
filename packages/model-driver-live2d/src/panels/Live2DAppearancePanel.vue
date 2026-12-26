<script setup lang="ts">
/**
 * The appearance panel: the profile body, edited the way the driver stores it (D-9).
 *
 * This is the driver's own settings UI for its own state, which is why it exists in the driver and not in the host:
 * `scale`, `anchorY`, `offsetX/Y`, `opacity` and the resting expression are Live2D's vocabulary, and AIRI must never
 * learn it. An edit is a **draft** (P3-D29): `input` publishes the live body, so every window's mount follows the
 * pointer at once and this window's preview needs no await, and nothing is written to the profile until the user
 * saves. The panel therefore says which of the two states it is in — the draft differs from the stored record, or it
 * does not — and a save writes the body the user is looking at. That is the difference between a slider that updates
 * the avatar and a slider that edits the avatar; committing per pointer move would make the record a transcript of the
 * drag. The panel never sends a cue, and it does not know whether anything is mounted at all.
 *
 * The controls are AIRI's own primitives (`@proj-airi/ui`), the same ones the legacy per-format panel used, so a
 * driver's settings look like the host's settings without the driver depending on the host's package.
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { Live2DProfileBody } from '../profile'
import type { StoredLive2DModel } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout, ColorPaletteExtractor, FieldInput, FieldRange, Select, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody } from '../profile'
import { commitProfileBody, previewProfileBody, profileBodyLiveKey, watchProfileBody } from '../storage'
import { loadPanelData } from './model-data'
import { previewLive2DColors } from './preview-context'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredLive2DModel>()
/** The draft: what the controls show and what every window's mount is drawing. */
const body = ref<Live2DProfileBody>({})
/** The profile as it is stored, which is the baseline the draft is compared against. */
const stored = shallowRef<Live2DProfileBody>({})
const error = ref<string>()
/** A save or publish that did not land. Reported beside the controls rather than replacing them, so the draft stays. */
const notice = ref<string>()
const saved = ref(false)
const saving = ref(false)

const expressions = computed(() => record.value?.expressions ?? [])
const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
/**
 * Whether the values in memory differ from the profile in storage.
 *
 * This is the question the panel exists to answer. A draft that matches the record has nothing to save; one that does
 * not is a change the user can still keep (Save) or lose (close the window), and saying so is the only honest thing
 * the UI can do about a value that is live but not durable.
 */
const dirty = computed(() => !isProfileBodyEqual(body.value, stored.value))

/**
 * The controls, as getters over the draft and setters that publish it.
 *
 * One write path: a slider's `input` reaches `apply`, and `apply` publishes the live body. Nothing here writes the
 * record, which is what the Save button and only the Save button does.
 */
const scale = computed<number>({
  get: () => body.value.scale ?? 1,
  set: value => apply('scale', value),
})
const anchorY = computed<number>({
  get: () => body.value.anchorY ?? 0.5,
  set: value => apply('anchorY', value),
})
const opacity = computed<number>({
  get: () => body.value.opacity ?? 1,
  set: value => apply('opacity', value),
})
/** `undefined` is what a half-typed number field holds; it is not a draft, and it must not become `0`. */
const offsetX = computed<number | undefined>({
  get: () => body.value.offsetX ?? 0,
  set: (value) => {
    if (typeof value === 'number' && Number.isFinite(value))
      apply('offsetX', value)
  },
})
const offsetY = computed<number | undefined>({
  get: () => body.value.offsetY ?? 0,
  set: (value) => {
    if (typeof value === 'number' && Number.isFinite(value))
      apply('offsetY', value)
  },
})
const expression = computed<string | number>({
  get: () => body.value.expression ?? '',
  set: (value) => {
    const key = String(value)
    // The select is editable: a typed key this model does not declare is not an expression (D5 — never a guess).
    if (key !== '' && !expressions.value.some(candidate => candidate.key === key))
      return
    apply('expression', key === ''
      ? undefined
      : key)
  },
})

/**
 * The expressions this model declares.
 *
 * "No expression" is the select's placeholder and its Clear button, not a row: reka-ui reserves the empty string for
 * "nothing selected" and throws on an item whose value is `''`. A model that declares an expression with an empty key
 * is dropped here for the same reason — a malformed catalogue must not take the panel host down with it.
 */
const expressionOptions = computed(() => expressions.value
  .filter(candidate => candidate.key.length > 0)
  .map(candidate => ({ label: candidate.label, value: candidate.key })))

const twoDecimals = (value: number) => value.toFixed(2)

let unwatchLive: Unsubscribe | undefined

/**
 * Follow the live body, so the panel edits what the mounts are showing.
 *
 * Another window's drag arrives here too: the draft becomes that value, which is why the dirty state is about memory
 * versus storage and not about this component's history of its own clicks.
 */
function bindLive(): void {
  unwatchLive?.()
  unwatchLive = undefined
  if (!props.profileId)
    return
  unwatchLive = watchProfileBody(props.services, props.modelId, props.profileId, (value) => {
    body.value = value
    saved.value = false
  })
  // The panel may open after the last write while another window is still holding a draft; ask for it explicitly.
  // The request retransmits what the holders have, so it cannot overwrite a newer draft (P3-D27).
  props.services.sharedValue.sync(profileBodyLiveKey(props.modelId, props.profileId))
}

/** The live body, when some window is editing this profile. */
function liveBody(): Live2DProfileBody | undefined {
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
    // Read the live body again rather than trusting the snapshot: a write during the await was already delivered to
    // `body` by the subscription, and this assignment must not put an older value back over it.
    body.value = liveBody() ?? data.body
    if (!data.record)
      error.value = t('model-drivers.live2d.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

/** Publish the draft to every window. Synchronous: memory, no backend. */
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

/** Store the draft. This is the only write of the profile record on this path. */
async function save() {
  if (!canEdit.value || !props.profileId || saving.value)
    return
  saving.value = true
  notice.value = undefined
  try {
    const written = await commitProfileBody(props.services, props.modelId, props.profileId)
    if (!written) {
      notice.value = t('model-drivers.live2d.appearance.profile-gone', { profileId: props.profileId })
      return
    }
    // Adopt what the record now holds rather than assuming this component's copy won: the live body is the value that
    // was written, and it is what the mount is still drawing.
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

function apply<K extends keyof Live2DProfileBody>(key: K, value: Live2DProfileBody[K]) {
  body.value = { ...body.value, [key]: value }
  saved.value = false
  publish()
}

function reset() {
  body.value = {}
  saved.value = false
  publish()
}

/** Back to "keep the last cue": no resting expression at all. */
function clearExpression() {
  apply('expression', undefined)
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
    :title="t('model-drivers.live2d.panel.appearance')"
    icon="i-solar:user-circle-bold-duotone"
    :description="t('model-drivers.live2d.appearance.description')"
  >
    <template v-if="props.profileId" #badges>
      <StatusBadge v-if="saved && !dirty" tone="success" icon="i-solar:check-circle-bold">
        {{ t('model-drivers.live2d.appearance.saved') }}
      </StatusBadge>
      <StatusBadge v-else-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.live2d.appearance.unsaved') }}
      </StatusBadge>
      <StatusBadge v-else tone="neutral">
        {{ t('model-drivers.live2d.appearance.profile') }} · {{ props.profileId }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />
    <Callout
      v-else-if="!props.profileId"
      theme="primary"
      :label="t('model-drivers.live2d.appearance.no-profile')"
    />

    <template v-else>
      <div
        v-if="isProfileBodyEmpty(body)"
        class="flex items-center gap-2 rounded-lg bg-primary-500/5 px-3 py-2 text-xs text-primary-700 ring-1 ring-primary-500/15 dark:text-primary-300"
      >
        <div class="i-solar:magic-stick-3-bold-duotone shrink-0 text-sm" />
        {{ t('model-drivers.live2d.appearance.default') }}
      </div>

      <SettingsGroup
        :title="t('model-drivers.live2d.appearance.transform')"
        icon="i-solar:ruler-cross-pen-bold-duotone"
      >
        <FieldRange
          v-model="scale"
          :min="0.1"
          :max="3"
          :step="0.05"
          :format-value="twoDecimals"
          :label="t('model-drivers.live2d.appearance.scale')"
          :disabled="!canEdit"
        />

        <FieldRange
          v-model="anchorY"
          :min="0"
          :max="1"
          :step="0.01"
          :format-value="twoDecimals"
          :label="t('model-drivers.live2d.appearance.anchor')"
          :disabled="!canEdit"
        />

        <FieldRange
          v-model="opacity"
          :min="0"
          :max="1"
          :step="0.01"
          :format-value="twoDecimals"
          :label="t('model-drivers.live2d.appearance.opacity')"
          :disabled="!canEdit"
        />

        <div class="grid grid-cols-2 gap-2">
          <FieldInput
            v-model="offsetX"
            type="number"
            :step="1"
            :label="t('model-drivers.live2d.appearance.offset-x')"
            :disabled="!canEdit"
          />
          <FieldInput
            v-model="offsetY"
            type="number"
            :step="1"
            :label="t('model-drivers.live2d.appearance.offset-y')"
            :disabled="!canEdit"
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.live2d.appearance.resting-expression')"
        icon="i-solar:emoji-funny-circle-bold-duotone"
      >
        <div class="flex items-center gap-2">
          <Select
            v-model="expression"
            class="min-w-0 flex-1"
            :options="expressionOptions"
            :placeholder="t('model-drivers.live2d.appearance.keep-last-cue')"
            :disabled="!canEdit"
          />
          <Button
            v-if="expression !== ''"
            size="sm"
            variant="secondary"
            :disabled="!canEdit"
            @click="clearExpression"
          >
            {{ t('model-drivers.live2d.appearance.clear-expression') }}
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.live2d.appearance.colors')"
        icon="i-solar:palette-bold-duotone"
      >
        <ColorPaletteExtractor
          :label="t('model-drivers.live2d.appearance.extract-colors')"
          :empty-label="t('model-drivers.live2d.appearance.colors-empty')"
          :error-label="t('model-drivers.live2d.appearance.colors-error')"
          :extract="previewLive2DColors"
        />
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.live2d.appearance.read-only') }}
      </p>
    </template>

    <template v-if="props.profileId && !error" #footer>
      <Button
        size="sm"
        variant="primary"
        :disabled="!canEdit || saving || !dirty"
        @click="save"
      >
        {{ t('model-drivers.live2d.appearance.action-save') }}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit"
        @click="reset"
      >
        {{ t('model-drivers.live2d.appearance.reset') }}
      </Button>
      <p v-if="notice" class="w-full text-xs text-red-600 dark:text-red-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
