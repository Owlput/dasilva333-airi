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

import { Button, Callout, Select, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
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
  {
    value: '',
    label: t('model-drivers.spine.motion.idle-auto'),
  },
  ...animations.value.map(animation => ({ value: animation.name, label: animation.name })),
])
const idle = computed<string>({
  get: () => body.value.idle ?? '',
  set: value => setField('idle', value === ''
    ? undefined
    : value),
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
  const next = current.includes(name)
    ? current.filter(entry => entry !== name)
    : [...current, name]
  // Keep the first pick so a second click can turn it into a real rotation; the panel explains when the
  // current draft has only one entry.
  body.value = {
    ...body.value,
    idleAnimations: next.length > 0
      ? next
      : undefined,
  }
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
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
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
    notice.value = cause instanceof Error
      ? cause.message
      : String(cause)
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
  <SettingsPanel
    :title="t('model-drivers.spine.panel.motion')"
    icon="i-solar:running-round-bold-duotone"
    :description="t('model-drivers.spine.motion.description')"
  >
    <template v-if="!error && catalogueReady" #badges>
      <StatusBadge v-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.spine.motion.unsaved') }}
      </StatusBadge>
      <StatusBadge v-else-if="saved" tone="success" icon="i-solar:check-circle-bold">
        {{ t('model-drivers.spine.motion.saved') }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <Callout
      v-else-if="!catalogueReady"
      theme="primary"
      :label="t('model-drivers.spine.motion.catalogue-pending')"
    />

    <template v-else>
      <SettingsGroup
        :title="t('model-drivers.spine.motion.idle')"
        icon="i-solar:play-circle-bold-duotone"
      >
        <Select v-model="idle" :options="idleOptions" :disabled="!canEdit" />
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.spine.motion.cycle')"
        icon="i-solar:refresh-circle-bold-duotone"
        :description="t('model-drivers.spine.motion.cycle-hint')"
      >
        <div class="grid grid-cols-2 gap-1.5">
          <Button
            v-for="animation in animations"
            :key="animation.name"
            class="min-w-0 justify-start"
            size="sm"
            :variant="cycle.includes(animation.name) ? 'primary' : 'secondary'"
            :disabled="!canEdit"
            :aria-pressed="cycle.includes(animation.name)"
            @click="toggleCycle(animation.name)"
          >
            <span class="truncate">{{ animation.name }}</span>
            <span v-if="animation.durationMs !== undefined" class="ml-auto shrink-0 text-[10px] opacity-60">
              {{ (animation.durationMs / 1000).toFixed(1) }}s
            </span>
          </Button>
        </div>
        <p v-if="cycle.length === 1" class="text-xs text-amber-600 dark:text-amber-400">
          {{ t('model-drivers.spine.motion.cycle-needs-more') }}
        </p>
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.spine.motion.read-only') }}
      </p>
    </template>

    <template v-if="!error && catalogueReady" #footer>
      <Button
        size="sm"
        variant="primary"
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
      <p v-if="notice" class="w-full text-xs text-red-600 dark:text-red-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
