<script setup lang="ts">
/**
 * The motion panel: which animation breathes when nothing is asked, and which ones take turns doing it.
 *
 * `idle` is a name the driver resolves fuzzily (exact → contains → first candidate), so the select offers the
 * catalogue plus the empty value, which means "let the driver pick" (idle → stand → first animation).
 * `idleAnimations` is the cycle: when one of these finishes, the next random *other* one starts, the legacy
 * `spine:idle` behavior with the prefix stripped at storage. Order here is display order; the pick is random.
 *
 * There is no motion import: a Spine skeleton carries all its own animations, so unlike MMD this panel only
 * curates names — it could not invent one the runtime would play. Drafting follows the profile-body rules
 * (P3-D28/D29); the panel never sends a cue.
 */
import type { ModelDriverPanelProps, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { SpineProfileBody } from '../profile'
import type { StoredSpine } from '../storage'

import { Button, Callout, Section, Select } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { isProfileBodyEqual, normalizeProfileBody } from '../profile'
import { commitProfileBody, previewProfileBody, watchProfileBody } from '../storage'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredSpine>()
const body = ref<SpineProfileBody>({})
const stored = shallowRef<SpineProfileBody>({})
const error = ref<string>()
const notice = ref<string>()
const saving = ref(false)
const saved = ref(false)

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => !isProfileBodyEqual(body.value, stored.value))
const animations = computed(() => record.value?.animations ?? [])
const catalogueReady = computed(() => animations.value.length > 0)

const idleOptions = computed(() => [
  { value: '', label: t('model-drivers.spine.motion.idle-auto') },
  ...animations.value.map(animation => ({ value: animation.name, label: animation.name })),
])
const idle = computed<string>({
  get: () => body.value.idle ?? '',
  set: value => setField('idle', value === '' ? undefined : value),
})

const cycle = computed(() => body.value.idleAnimations ?? [])

function setField<K extends keyof SpineProfileBody>(key: K, value: SpineProfileBody[K]): void {
  if (!canEdit.value || !props.profileId)
    return
  body.value = { ...body.value, [key]: value }
  preview()
}

function toggleCycle(name: string): void {
  if (!canEdit.value || !props.profileId)
    return
  const current = body.value.idleAnimations ?? []
  const next = current.includes(name) ? current.filter(entry => entry !== name) : [...current, name]
  // A cycle needs a partner to be a cycle: dropping to one entry is the same as no cycle at all.
  body.value = { ...body.value, idleAnimations: next.length >= 2 ? next : undefined }
  preview()
}

function preview(): void {
  if (!props.profileId)
    return
  previewProfileBody({ storage: props.services.storage, sharedValue: props.services.sharedValue }, props.modelId, props.profileId, body.value)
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
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function save(): Promise<void> {
  if (!canEdit.value || !props.profileId || saving.value)
    return
  saving.value = true
  notice.value = undefined
  try {
    await commitProfileBody({ storage: props.services.storage, sharedValue: props.services.sharedValue }, props.modelId, props.profileId)
    stored.value = normalizeProfileBody(body.value)
    saved.value = true
    window.setTimeout(() => {
      saved.value = false
    }, 1500)
  }
  catch (cause) {
    notice.value = cause instanceof Error ? cause.message : String(cause)
  }
  finally {
    saving.value = false
  }
}

function reset(): void {
  body.value = normalizeProfileBody(stored.value)
  preview()
}

let unwatch: Unsubscribe | undefined
onMounted(() => {
  void load()
  if (props.profileId) {
    unwatch = watchProfileBody(
      { storage: props.services.storage, sharedValue: props.services.sharedValue },
      props.modelId,
      props.profileId,
      next => body.value = next,
    )
  }
})
onUnmounted(() => unwatch?.())
</script>

<template>
  <Section :title="t('model-drivers.spine.motion.title')" icon="i-solar:running-round-bold-duotone" size="sm">
    <div class="flex flex-col gap-4">
      <p class="text-xs text-neutral-500 dark:text-neutral-400">
        {{ t('model-drivers.spine.motion.description') }}
      </p>
      <Callout v-if="error" tone="danger">
        {{ error }}
      </Callout>

      <template v-else-if="!catalogueReady">
        <Callout tone="info">
          {{ t('model-drivers.spine.motion.catalogue-pending') }}
        </Callout>
      </template>

      <template v-else>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.motion.idle') }}</span>
          <Select v-model="idle" :options="idleOptions" :disabled="!canEdit" />
        </label>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.motion.cycle') }}</span>
          <p class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.spine.motion.cycle-hint') }}
          </p>
          <div class="flex flex-wrap gap-1">
            <Button
              v-for="animation in animations"
              :key="animation.name"
              size="sm"
              :variant="cycle.includes(animation.name) ? 'primary' : 'secondary'"
              :disabled="!canEdit"
              @click="toggleCycle(animation.name)"
            >
              {{ animation.name }}
              <span v-if="animation.durationMs !== undefined" class="ml-1 text-xs opacity-60">
                {{ (animation.durationMs / 1000).toFixed(1) }}s
              </span>
            </Button>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <Button
            size="sm"
            :disabled="!canEdit || saving || !dirty"
            @click="save"
          >
            {{ t('model-drivers.spine.motion.action-save') }}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            :disabled="!canEdit"
            @click="reset"
          >
            {{ t('model-drivers.spine.motion.reset') }}
          </Button>
          <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
            {{ t('model-drivers.spine.motion.unsaved') }}
          </span>
          <span v-else-if="saved" class="text-xs text-emerald-600 dark:text-emerald-400">
            {{ t('model-drivers.spine.motion.saved') }}
          </span>
        </div>

        <p v-if="notice" class="text-xs text-red-600 dark:text-red-400">
          {{ notice }}
        </p>

        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.spine.motion.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
