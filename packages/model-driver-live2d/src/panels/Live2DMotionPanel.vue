<script setup lang="ts">
/**
 * The motion panel: what this model plays when nothing is being cued.
 *
 * A Live2D model is never still, and the library decides that on its own: whenever the motion queue empties it starts a
 * random motion from the model's `Idle` group. That is a good default and a bad rule — some models ship one looping
 * idle a user wants stopped, some ship gestures they want in the rotation, and a model with no `Idle` group holds a pose
 * forever. This panel is where the user answers it, per model (`../motion`).
 *
 * Every control is discrete, so every control writes and commits in one step (P3-D28's `write*` pair): the live value
 * reaches every window's mount at once and the record survives a reload. Nothing here sends a cue — the mount reads the
 * policy from storage/sharedValue itself — except the play button, which is a transient preview cue and cannot change
 * the saved appearance of the profile.
 *
 * The pool is shown as the model's own catalogue, not as free text: a policy that named a motion the model does not have
 * would make the renderer start nothing at all, which looks exactly like a frozen avatar.
 */
import type { Cue, ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { Live2DMotionPolicy } from '../motion'
import type { StoredLive2DModel } from '../storage'

import { CueKind, CueSource } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, FieldCheckbox, Section, SelectTab } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { commitModelMotionPolicy, DEFAULT_MOTION_POLICY, keyOfMotion, previewModelMotionPolicy, readModelMotionPolicy } from '../motion'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredLive2DModel>()
const policy = ref<Live2DMotionPolicy>({ ...DEFAULT_MOTION_POLICY, idleKeys: [] })
const error = ref<string>()
const notice = ref<string>()
const canEdit = computed(() => !props.readOnly)

const idleModes = computed(() => [
  { value: 'rotate', label: t('model-drivers.live2d.motion.mode-rotate') },
  { value: 'hold', label: t('model-drivers.live2d.motion.mode-hold') },
])
const orders = computed(() => [
  { value: 'random', label: t('model-drivers.live2d.motion.order-random') },
  { value: 'sequential', label: t('model-drivers.live2d.motion.order-sequential') },
])

const motions = computed(() => record.value?.motions ?? [])
const chosen = computed(() => new Set(policy.value.idleKeys))
/**
 * Whether the rotation is the library's fallback.
 *
 * The renderer treats an empty pool as "the model's own `Idle` group" (`live2d/pipeline.ts`), because that is what the
 * library would have played. The panel says so instead of showing an empty list, which would read as "nothing plays".
 */
const usesModelIdleGroup = computed(() => policy.value.idleKeys.length === 0)
const idleGroupMotions = computed(() => motions.value.filter(motion => motion.group.toLowerCase() === 'idle'))

/** The controls are `SelectTab`/`FieldCheckbox` models, so each one is a computed pair over the policy. */
const idleMode = computed<string | number>({
  get: () => policy.value.idle,
  set: value => apply({ ...policy.value, idle: value === 'hold' ? 'hold' : 'rotate' }),
})
const motionOrder = computed<string | number>({
  get: () => policy.value.order,
  set: value => apply({ ...policy.value, order: value === 'sequential' ? 'sequential' : 'random' }),
})
const sound = computed<boolean>({
  get: () => policy.value.sound,
  set: value => apply({ ...policy.value, sound: value }),
})

async function load() {
  error.value = undefined
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    if (!data.record) {
      error.value = t('model-drivers.live2d.error.model-missing', { modelId: props.modelId })
      return
    }
    policy.value = await readModelMotionPolicy(props.services, props.modelId)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

/**
 * One discrete edit, in the two steps P3-D28 describes: publish now, commit when the backend answers.
 *
 * The live value is assigned synchronously, so a click moves the control and every window's mount before the record is
 * written — a `SelectTab` driven by `v-model` would otherwise show the old value until the index write settles.
 */
function apply(next: Live2DMotionPolicy) {
  if (!canEdit.value)
    return
  error.value = undefined
  notice.value = undefined
  try {
    policy.value = previewModelMotionPolicy(props.services, props.modelId, next)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    return
  }
  void commit()
}

async function commit() {
  try {
    await commitModelMotionPolicy(props.services, props.modelId)
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

/**
 * Toggle one motion in the rotation.
 *
 * A `Set` built from the stored list keeps the existing order and appends what the user adds, which is exactly what
 * `sequential` plays — sorting it would reorder a rotation the user already arranged.
 */
function toggle(key: string) {
  const keys = new Set(policy.value.idleKeys)
  if (keys.has(key))
    keys.delete(key)
  else
    keys.add(key)
  apply({ ...policy.value, idleKeys: [...keys] })
}

/** Every motion this model ships, in catalogue order. */
function selectAll() {
  apply({ ...policy.value, idleKeys: motions.value.map(motion => keyOfMotion(motion.group, motion.index)) })
}

/** Back to the library's own pool: the model's `Idle` group. */
function useModelIdleGroup() {
  apply({ ...policy.value, idleKeys: [] })
}

function reset() {
  apply({ ...DEFAULT_MOTION_POLICY, idleKeys: [] })
}

/** Audition one motion. Transient by contract: a panel never changes the renderer's saved state (RFC 0002 section 11). */
async function preview(key: string) {
  notice.value = undefined
  const cue: Cue = { kind: CueKind.MOTION, key }
  const sent = await props.services.cues.send({
    cues: [cue],
    source: CueSource.USER,
    override: true,
    persistent: false,
    target: { modelDriverId: props.services.modelDriverId },
  })
  if (!sent.ok) {
    notice.value = t('model-drivers.live2d.motion.play-failed', { message: sent.error.message })
    return
  }
  const settled = await sent.value.settled
  if (!settled.ok) {
    notice.value = t('model-drivers.live2d.motion.play-failed', { message: settled.error.message })
    return
  }
  const refused = settled.value.results.find(result => result.status === 'rejected')
  notice.value = refused && refused.status === 'rejected'
    ? t('model-drivers.live2d.motion.play-refused', { reason: refused.reason })
    : undefined
}

onMounted(() => {
  void load()
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <Section :title="t('model-drivers.live2d.panel.motion')" icon="i-solar:running-2-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else>
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.motion.intro', { modelId: props.modelId }) }}
        </p>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.live2d.motion.idle') }}
          </span>
          <SelectTab
            v-model="idleMode"
            :options="idleModes"
            size="sm"
            :disabled="!canEdit"
          />
          <span class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ policy.idle === 'hold' ? t('model-drivers.live2d.motion.idle-hold-hint') : t('model-drivers.live2d.motion.idle-rotate-hint') }}
          </span>
        </div>

        <p v-if="motions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.motion.no-motions') }}
        </p>

        <template v-else>
          <div class="flex flex-col gap-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
                {{ t('model-drivers.live2d.motion.pool') }}
              </span>
              <div class="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="ghost" :disabled="!canEdit" @click="selectAll">
                  {{ t('model-drivers.live2d.motion.pool-all') }}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  :disabled="!canEdit || usesModelIdleGroup"
                  @click="useModelIdleGroup"
                >
                  {{ t('model-drivers.live2d.motion.pool-idle-group') }}
                </Button>
              </div>
            </div>

            <p class="text-xs text-neutral-500 dark:text-neutral-400">
              {{ usesModelIdleGroup
                ? t('model-drivers.live2d.motion.pool-fallback', { count: idleGroupMotions.length })
                : t('model-drivers.live2d.motion.pool-count', { count: policy.idleKeys.length }) }}
            </p>

            <ul class="max-h-72 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
              <li
                v-for="motion in motions"
                :key="motion.key"
                class="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
              >
                <label class="min-w-0 flex flex-1 items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    class="accent-purple-500"
                    :checked="chosen.has(motion.key)"
                    :disabled="!canEdit"
                    @change="toggle(motion.key)"
                  >
                  <span class="truncate text-neutral-600 font-mono dark:text-neutral-300">{{ motion.group }} #{{ motion.index }}</span>
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.live2d.motion.play')"
                  :disabled="!canEdit"
                  @click="preview(motion.key)"
                />
              </li>
            </ul>

            <span v-if="usesModelIdleGroup && idleGroupMotions.length === 0" class="text-xs text-amber-600 dark:text-amber-400">
              {{ t('model-drivers.live2d.motion.pool-no-idle-group') }}
            </span>
          </div>

          <div class="flex flex-col gap-1">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.live2d.motion.order') }}
            </span>
            <SelectTab
              v-model="motionOrder"
              :options="orders"
              size="sm"
              :disabled="!canEdit || policy.idle === 'hold'"
            />
          </div>
        </template>

        <FieldCheckbox
          v-model="sound"
          :label="t('model-drivers.live2d.motion.sound')"
          :description="t('model-drivers.live2d.motion.sound-hint')"
          :disabled="!canEdit"
        />

        <Button class="self-start" size="sm" variant="secondary" :disabled="!canEdit" @click="reset">
          {{ t('model-drivers.live2d.motion.reset') }}
        </Button>

        <p v-if="notice" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ notice }}
        </p>
        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.live2d.motion.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
