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
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { Live2DProfileBody } from '../profile'
import type { StoredLive2DModel } from '../storage'

import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody } from '../profile'
import { commitProfileBody, previewProfileBody, profileBodyLiveKey, watchProfileBody } from '../storage'
import { loadPanelData } from './model-data'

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
    // Read the live body again rather than trusting the snapshot: a write during the await was already delivered to
    // `body` by the subscription, and this assignment must not put an older value back over it.
    body.value = liveBody() ?? data.body
    if (!data.record)
      error.value = t('model-drivers.live2d.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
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
  <div class="flex flex-col gap-3 text-xs">
    <p v-if="error" class="rounded bg-red-500/10 p-2 text-red-300">
      {{ error }}
    </p>

    <p v-else-if="!props.profileId" class="rounded p-2 text-neutral-400">
      {{ t('model-drivers.live2d.appearance.no-profile') }}
    </p>

    <template v-else>
      <div class="flex items-center justify-between gap-2">
        <span class="text-neutral-400">
          {{ t('model-drivers.live2d.appearance.profile') }} <code>{{ props.profileId }}</code>
          <template v-if="isProfileBodyEmpty(body)">
            — {{ t('model-drivers.live2d.appearance.default') }}
          </template>
        </span>
        <span v-if="saved && !dirty" class="text-emerald-400">{{ t('model-drivers.live2d.appearance.saved') }}</span>
      </div>

      <label class="grid gap-1">
        <span class="flex justify-between"><span>{{ t('model-drivers.live2d.appearance.scale') }}</span><code>{{ body.scale ?? 1 }}</code></span>
        <input
          type="range" min="0.1" max="3" step="0.05" :value="body.scale ?? 1" :disabled="!canEdit"
          class="w-full" @input="apply('scale', Number(($event.target as HTMLInputElement).value))"
        >
      </label>

      <label class="grid gap-1">
        <span class="flex justify-between"><span>{{ t('model-drivers.live2d.appearance.anchor') }}</span><code>{{ body.anchorY ?? 0.5 }}</code></span>
        <input
          type="range" min="0" max="1" step="0.01" :value="body.anchorY ?? 0.5" :disabled="!canEdit"
          class="w-full" @input="apply('anchorY', Number(($event.target as HTMLInputElement).value))"
        >
      </label>

      <label class="grid gap-1">
        <span class="flex justify-between"><span>{{ t('model-drivers.live2d.appearance.opacity') }}</span><code>{{ body.opacity ?? 1 }}</code></span>
        <input
          type="range" min="0" max="1" step="0.01" :value="body.opacity ?? 1" :disabled="!canEdit"
          class="w-full" @input="apply('opacity', Number(($event.target as HTMLInputElement).value))"
        >
      </label>

      <div class="grid grid-cols-2 gap-2">
        <label class="grid gap-1">
          <span>{{ t('model-drivers.live2d.appearance.offset-x') }}</span>
          <input
            type="number" step="1" :value="body.offsetX ?? 0" :disabled="!canEdit"
            class="rounded bg-neutral-800 px-2 py-1" @change="apply('offsetX', Number(($event.target as HTMLInputElement).value))"
          >
        </label>
        <label class="grid gap-1">
          <span>{{ t('model-drivers.live2d.appearance.offset-y') }}</span>
          <input
            type="number" step="1" :value="body.offsetY ?? 0" :disabled="!canEdit"
            class="rounded bg-neutral-800 px-2 py-1" @change="apply('offsetY', Number(($event.target as HTMLInputElement).value))"
          >
        </label>
      </div>

      <label class="grid gap-1">
        <span>{{ t('model-drivers.live2d.appearance.resting-expression') }}</span>
        <select
          class="rounded bg-neutral-800 px-2 py-1" :value="body.expression ?? ''" :disabled="!canEdit"
          @change="apply('expression', ($event.target as HTMLSelectElement).value || undefined)"
        >
          <option value="">
            {{ t('model-drivers.live2d.appearance.keep-last-cue') }}
          </option>
          <option v-for="expression in expressions" :key="expression.key" :value="expression.key">
            {{ expression.label }}
          </option>
        </select>
      </label>

      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="rounded bg-neutral-800 px-2 py-1" :disabled="!canEdit || saving || !dirty" @click="save">
          {{ t('model-drivers.live2d.appearance.action-save') }}
        </button>
        <button type="button" class="rounded bg-neutral-800 px-2 py-1" :disabled="!canEdit" @click="reset">
          {{ t('model-drivers.live2d.appearance.reset') }}
        </button>
        <span v-if="dirty" class="text-amber-300">{{ t('model-drivers.live2d.appearance.unsaved') }}</span>
      </div>

      <p v-if="notice" class="text-red-300">
        {{ notice }}
      </p>

      <p v-if="props.readOnly" class="text-neutral-500">
        {{ t('model-drivers.live2d.appearance.read-only') }}
      </p>
    </template>
  </div>
</template>
