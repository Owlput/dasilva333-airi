<script setup lang="ts">
/**
 * The Studio panel: this rig's vocabulary, annotated by the user and auditioned on the live model.
 *
 * The MMD shape of the Live2D/VRM/Spine Studio: two catalogues — the logical morph slots the prompt speaks,
 * and the VMD names both motion views union — edited through the record's annotation side-maps (`./studio`,
 * because the rows are rewritten by every mount and motions live in records of their own). Each row carries
 * the four names an ACT token can have, auditions itself with a transient cue, and answers "how it works"
 * from what is genuinely known: which raw morph implements a slot, how long a clip was measured to run.
 */
import type { Cue, ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { StoredMMD, StoredMMDMotionRecord } from '../storage'
import type { StudioAnnotationFields } from './studio'

import { CueKind, CueSource, ResetScope } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Section, SelectTab } from '@proj-airi/ui'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { motionNote, publishedMotionName, publishedSlotName, slotNote } from '../annotations'
import { slotLabel } from '../prompt'
import { loadPanelData } from './model-data'
import { commitStudioAnnotationEdit } from './studio'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredMMD>()
const custom = shallowRef<StoredMMDMotionRecord[]>([])
const error = ref<string>()
const notice = ref<string>()
const canEdit = computed(() => !props.readOnly)

const slots = computed(() => record.value?.resolvedSlots ?? [])
/** The motion rows: the prompt's own merged view, so the Studio annotates exactly what the text will speak. */
const motions = computed(() => {
  if (!record.value)
    return []
  const names = new Map<string, number | undefined>()
  for (const motion of custom.value)
    names.set(motion.name, motion.durationMs)
  for (const motion of record.value.motions ?? []) {
    if (!names.has(motion.label))
      names.set(motion.label, motion.durationMs)
  }
  return [...names].map(([name, durationMs]) => ({ name, durationMs }))
})

/** One row opens at a time: the desk is a conversation with one item, not a wall of forms. */
const expanded = ref<string>()

function rowId(kind: AnnotationKind, key: string): string {
  return `${kind}:${key}`
}

function toggleRow(kind: AnnotationKind, key: string): void {
  const id = rowId(kind, key)
  expanded.value = expanded.value === id
    ? undefined
    : id
}

async function load() {
  error.value = undefined
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    custom.value = data.custom
    if (!data.record)
      error.value = t('model-drivers.mmd.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

/** One transient cue to this driver's mounts; the audition path the Motion panel already uses. */
async function sendCue(cue: Cue) {
  const sent = await props.services.cues.send({
    cues: [cue],
    source: CueSource.USER,
    override: true,
    // Transient by contract: a panel never writes the renderer's saved state (RFC 0002 section 11).
    persistent: false,
    target: { modelDriverId: props.services.modelDriverId },
  })
  if (!sent.ok) {
    notice.value = t('model-drivers.mmd.studio.send-failed', { message: sent.error.message })
    return
  }
  const settled = await sent.value.settled
  if (!settled.ok) {
    notice.value = t('model-drivers.mmd.studio.send-failed', { message: settled.error.message })
    return
  }
  const refused = settled.value.results.find(result => result.status === 'rejected')
  notice.value = refused && refused.status === 'rejected'
    ? t('model-drivers.mmd.studio.refused', { reason: refused.reason })
    : undefined
}

function auditionSlot(slot: string) {
  void sendCue({ kind: CueKind.EXPRESSION, key: slot })
}

function auditionMotion(name: string) {
  void sendCue({ kind: CueKind.MOTION, key: name })
}

function clearExpression() {
  void sendCue({ kind: CueKind.RESET, scope: ResetScope.EXPRESSION })
}

function inputValue(event: Event): string {
  return (event.target as HTMLTextAreaElement).value
}

/** Commit one annotation field; a refused write reloads so the inputs show the stored truth. */
async function commit(kind: AnnotationKind, key: string, patch: StudioAnnotationFields) {
  if (!canEdit.value)
    return
  error.value = undefined
  notice.value = undefined
  const outcome = await commitStudioAnnotationEdit(props.services, props.modelId, { kind, key, ...patch })
  if (!outcome.ok) {
    error.value = outcome.error === 'call-name-conflict'
      ? t('model-drivers.mmd.studio.conflict', { name: outcome.conflictKey ?? '' })
      : outcome.error === 'unknown-key'
        ? t('model-drivers.mmd.studio.error.unknown-key')
        : t('model-drivers.mmd.error.model-missing', { modelId: props.modelId })
    await load()
    return
  }
  record.value = outcome.record
  custom.value = outcome.custom
  notice.value = outcome.changed
    ? t('model-drivers.mmd.studio.saved')
    : undefined
}

function commitField(kind: AnnotationKind, key: string, field: keyof StudioAnnotationFields, event: Event) {
  void commit(kind, key, {
    [field]: inputValue(event),
  } as StudioAnnotationFields)
}

/** The published token a row would produce right now, shown so the name and its wire form are never a mystery. */
function slotTokenFor(slot: string): string {
  const published = record.value
    ? publishedSlotName(record.value, slot)
    : slot
  return `<|ACT:emotion="${published}"|>`
}

function motionTokenFor(name: string): string {
  const published = record.value
    ? publishedMotionName(record.value, name)
    : name
  return `<|ACT:motion="${published}"|>`
}

/** The raw morph this rig implements a slot with, when the last load found one. */
function slotMorph(slot: string): string | undefined {
  return record.value?.morphs.find(morph => morph.slot === slot)?.name
}

function formatDuration(ms?: number): string | undefined {
  return ms === undefined
    ? undefined
    : `${(ms / 1000).toFixed(1)}s`
}

/** The auto-cycle: play every resolved slot in turn on the live model. */
const cycling = ref(false)
const dwellMs = ref<number>(1800)
const dwellOptions = computed(() => [
  {
    value: 900,
    label: t('model-drivers.mmd.studio.dwell-fast'),
  },
  {
    value: 1800,
    label: t('model-drivers.mmd.studio.dwell-normal'),
  },
  {
    value: 3200,
    label: t('model-drivers.mmd.studio.dwell-slow'),
  },
])
let cycleTimer: ReturnType<typeof setInterval> | undefined
let cycleCursor = 0

async function cycleStep() {
  const list = slots.value
  if (!cycling.value || list.length === 0) {
    stopCycling(false)
    return
  }
  const slot = list[cycleCursor % list.length]
  cycleCursor += 1
  await sendCue({ kind: CueKind.EXPRESSION, key: slot })
}

function startCycling() {
  if (cycling.value || slots.value.length === 0)
    return
  cycling.value = true
  cycleCursor = 0
  cycleTimer = setInterval(() => void cycleStep(), dwellMs.value)
  void cycleStep()
}

function stopCycling(clears: boolean) {
  if (cycleTimer !== undefined) {
    clearInterval(cycleTimer)
    cycleTimer = undefined
  }
  cycling.value = false
  if (clears)
    clearExpression()
}

// A dwell change mid-cycle restarts the interval rather than waiting out the old one.
watch(dwellMs, () => {
  if (!cycling.value || cycleTimer === undefined)
    return
  clearInterval(cycleTimer)
  cycleTimer = setInterval(() => void cycleStep(), dwellMs.value)
})

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  stopCycling(false)
})

watch(() => [props.modelId, props.profileId], () => {
  stopCycling(false)
  expanded.value = undefined
  void load()
})
</script>

<template>
  <Section :title="t('model-drivers.mmd.panel.studio')" icon="i-solar:tuning-2-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else>
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.studio.intro') }}
        </p>

        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.mmd.studio.expressions', { count: slots.length }) }}
            </span>
            <div class="flex flex-wrap items-center gap-1">
              <Button
                size="sm"
                :variant="cycling ? 'secondary' : 'ghost'"
                :icon="cycling ? 'i-solar:stop-circle-bold' : 'i-solar:play-circle-bold-duotone'"
                :disabled="slots.length === 0"
                @click="cycling ? stopCycling(true) : startCycling()"
              >
                {{ cycling ? t('model-drivers.mmd.studio.cycle-stop') : t('model-drivers.mmd.studio.cycle') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="i-solar:undo-left-bold-duotone"
                :title="t('model-drivers.mmd.studio.clear')"
                :disabled="slots.length === 0"
                @click="clearExpression"
              />
            </div>
          </div>

          <p v-if="slots.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.studio.no-expressions') }}
          </p>

          <ul v-else class="max-h-96 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
            <li
              v-for="slot in slots"
              :key="slot"
              class="flex flex-col rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
            >
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  :icon="expanded === rowId('slot', slot) ? 'i-solar:alt-arrow-up-linear' : 'i-solar:alt-arrow-down-linear'"
                  :title="t('model-drivers.mmd.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('slot', slot)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 placeholder:opacity-50 focus:ring-purple-400/60"
                  :value="slotNote(record!, slot)?.label ?? ''"
                  :placeholder="slotLabel(slot)"
                  :aria-label="t('model-drivers.mmd.studio.name-aria')"
                  :disabled="!canEdit"
                  @change="commitField('slot', slot, 'label', $event)"
                >
                <span class="w-24 shrink-0 truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500" :title="slot">
                  {{ slot }}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.mmd.studio.play')"
                  @click="auditionSlot(slot)"
                />
              </div>

              <div v-if="expanded === rowId('slot', slot)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.mmd.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="slotNote(record!, slot)?.description ?? ''"
                    :placeholder="t('model-drivers.mmd.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('slot', slot, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.mmd.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="slotNote(record!, slot)?.callName ?? ''"
                      :placeholder="slot"
                      :disabled="!canEdit"
                      @change="commitField('slot', slot, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="slotTokenFor(slot)">{{ slotTokenFor(slot) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.mmd.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.mmd.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="slotNote(record!, slot)?.promptNote ?? ''"
                    :placeholder="t('model-drivers.mmd.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('slot', slot, 'promptNote', $event)"
                  />
                </label>

                <div v-if="slotMorph(slot)" class="text-[10px] text-neutral-500 dark:text-neutral-400">
                  {{ t('model-drivers.mmd.studio.facts-morph') }}: <code class="font-mono">{{ slotMorph(slot) }}</code>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.mmd.studio.dwell') }}
          </span>
          <SelectTab
            v-model="dwellMs"
            :options="dwellOptions"
            size="sm"
            class="min-w-40"
          />
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.mmd.studio.motions', { count: motions.length }) }}
          </span>

          <p v-if="motions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.studio.no-motions') }}
          </p>

          <ul v-else class="max-h-96 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
            <li
              v-for="motion in motions"
              :key="motion.name"
              class="flex flex-col rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
            >
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  :icon="expanded === rowId('motion', motion.name) ? 'i-solar:alt-arrow-up-linear' : 'i-solar:alt-arrow-down-linear'"
                  :title="t('model-drivers.mmd.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('motion', motion.name)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 placeholder:opacity-50 focus:ring-purple-400/60"
                  :value="motionNote(record!, motion.name)?.label ?? ''"
                  :placeholder="`${motion.name} (custom)`"
                  :aria-label="t('model-drivers.mmd.studio.name-aria')"
                  :disabled="!canEdit"
                  @change="commitField('motion', motion.name, 'label', $event)"
                >
                <span class="w-24 shrink-0 truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500" :title="motion.name">
                  {{ motion.name }}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.mmd.studio.play')"
                  @click="auditionMotion(motion.name)"
                />
              </div>

              <div v-if="expanded === rowId('motion', motion.name)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.mmd.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="motionNote(record!, motion.name)?.description ?? ''"
                    :placeholder="t('model-drivers.mmd.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('motion', motion.name, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.mmd.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="motionNote(record!, motion.name)?.callName ?? ''"
                      :placeholder="motion.name"
                      :disabled="!canEdit"
                      @change="commitField('motion', motion.name, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="motionTokenFor(motion.name)">{{ motionTokenFor(motion.name) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.mmd.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.mmd.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="motionNote(record!, motion.name)?.promptNote ?? ''"
                    :placeholder="t('model-drivers.mmd.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('motion', motion.name, 'promptNote', $event)"
                  />
                </label>

                <div v-if="formatDuration(motion.durationMs)" class="text-[10px] text-neutral-500 dark:text-neutral-400">
                  {{ t('model-drivers.mmd.studio.facts-duration') }}: {{ formatDuration(motion.durationMs) }}
                </div>
              </div>
            </li>
          </ul>
        </div>

        <p v-if="notice" class="text-xs text-neutral-600 dark:text-neutral-300">
          {{ notice }}
        </p>
        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.mmd.studio.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
