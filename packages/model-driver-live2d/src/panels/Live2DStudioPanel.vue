<script setup lang="ts">
/**
 * The Studio panel: this model's vocabulary, annotated by the user and auditioned on the live mount.
 *
 * This is the driver-lane heir of the legacy `EmotionCalibrationStudio` — the part of it that belongs to a model,
 * not to an onboarding flow: every expression and motion gets the four names it can have (human name, human note,
 * the name the model quotes, the note the model reads), each row can audition itself on the preview mount, the
 * auto-cycle plays the whole face catalogue in turn, and "how it works" answers what the token actually does —
 * the `.exp3.json` parameters a face sets, the `.motion3.json` a motion runs, its loop/sound/fade facts.
 *
 * A field commits on blur, one durable write (P3-D28 is about dragged knobs; a text field has no live half).
 * The write path and the prompt follow-through are in `./studio`; an authored prompt is never overwritten here.
 * Previews are transient (`persistent: false`), so no audition changes the profile's saved appearance, and
 * unmounting stops a running cycle.
 */
import type { Cue, ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { StoredLive2DExpression, StoredLive2DModel, StoredLive2DMotion } from '../storage'
import type { StudioAnnotationFields } from './studio'

import { CueKind, CueSource, ResetScope } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Section, SelectTab } from '@proj-airi/ui'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { enrichLive2DRecordFacts } from '../import-probe'
import { expressionTokenName, motionDisplayName, motionTokenName } from '../storage'
import { loadPanelData } from './model-data'
import { commitStudioAnnotationEdit } from './studio'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredLive2DModel>()
const error = ref<string>()
const notice = ref<string>()
const canEdit = computed(() => !props.readOnly)

const expressions = computed(() => record.value?.expressions ?? [])
const motions = computed(() => record.value?.motions ?? [])

/** Names the file brought instead of the user: an expression still showing its own key is an uncalibrated one. */
const hasTechnicalNames = computed(() =>
  expressions.value.some(expression => expression.label === expression.key))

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
    if (!data.record)
      error.value = t('model-drivers.live2d.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

/** One transient cue to this driver's mounts; the audition path the Capabilities panel already uses. */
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
    notice.value = t('model-drivers.live2d.studio.send-failed', { message: sent.error.message })
    return
  }
  const settled = await sent.value.settled
  if (!settled.ok) {
    notice.value = t('model-drivers.live2d.studio.send-failed', { message: settled.error.message })
    return
  }
  const refused = settled.value.results.find(result => result.status === 'rejected')
  notice.value = refused && refused.status === 'rejected'
    ? t('model-drivers.live2d.studio.refused', { reason: refused.reason })
    : undefined
}

function auditionExpression(key: string) {
  void sendCue({ kind: CueKind.EXPRESSION, key })
}

function auditionMotion(key: string) {
  void sendCue({ kind: CueKind.MOTION, key })
}

function clearExpression() {
  void sendCue({ kind: CueKind.RESET, scope: ResetScope.EXPRESSION })
}

function inputValue(event: Event): string {
  return (event.target as HTMLTextAreaElement).value
}

/**
 * Commit one annotation field.
 *
 * A refused write (conflict, unknown key) reloads the record so the inputs show the stored truth rather than
 * whatever was typed at refusal time; a written one adopts the returned record directly.
 */
async function commit(kind: AnnotationKind, key: string, patch: StudioAnnotationFields) {
  if (!canEdit.value)
    return
  error.value = undefined
  notice.value = undefined
  const outcome = await commitStudioAnnotationEdit(props.services, props.modelId, { kind, key, ...patch })
  if (!outcome.ok) {
    error.value = outcome.error === 'call-name-conflict'
      ? t('model-drivers.live2d.studio.conflict', { name: outcome.conflictKey ?? '' })
      : outcome.error === 'unknown-key'
        ? t('model-drivers.live2d.studio.error.unknown-key')
        : t('model-drivers.live2d.error.model-missing', { modelId: props.modelId })
    await load()
    return
  }
  record.value = outcome.record
  notice.value = outcome.changed
    ? t('model-drivers.live2d.studio.saved')
    : undefined
}

function commitField(kind: AnnotationKind, key: string, field: keyof StudioAnnotationFields, event: Event) {
  void commit(kind, key, {
    [field]: inputValue(event),
  } as StudioAnnotationFields)
}

/** The published token a row would produce right now, shown so the name and its wire form are never a mystery. */
function tokenFor(expression: StoredLive2DExpression): string {
  return `<|ACT:emotion="${expressionTokenName(expression)}"|>`
}

function motionTokenFor(motion: StoredLive2DMotion): string {
  return `<|ACT:motion="${motionTokenName(motion)}"|>`
}

/** Records imported before the probe parsed facts carry none; the archive is still in storage, so ask it. */
const factsBusy = ref(false)

async function readFacts() {
  if (!record.value || factsBusy.value)
    return
  factsBusy.value = true
  notice.value = undefined
  try {
    const enriched = await enrichLive2DRecordFacts(props.services.storage, record.value)
    if (enriched)
      record.value = enriched
    else
      notice.value = t('model-drivers.live2d.studio.facts-failed')
  }
  finally {
    factsBusy.value = false
  }
}

function hasFacts(entry: { file?: string, params?: unknown[], loop?: boolean, sound?: string, priority?: number }): boolean {
  return entry.file !== undefined || entry.params !== undefined || entry.loop !== undefined
    || entry.sound !== undefined || entry.priority !== undefined
}

/** The auto-cycle: the old studio's calibration walk, reduced to a cue per tick. */
const cycling = ref(false)
const dwellMs = ref<number>(1800)
const dwellOptions = computed(() => [
  {
    value: 900,
    label: t('model-drivers.live2d.studio.dwell-fast'),
  },
  {
    value: 1800,
    label: t('model-drivers.live2d.studio.dwell-normal'),
  },
  {
    value: 3200,
    label: t('model-drivers.live2d.studio.dwell-slow'),
  },
])
let cycleTimer: ReturnType<typeof setInterval> | undefined
let cycleCursor = 0

async function cycleStep() {
  const list = expressions.value
  if (!cycling.value || list.length === 0) {
    stopCycling(false)
    return
  }
  const expression = list[cycleCursor % list.length]
  cycleCursor += 1
  await sendCue({ kind: CueKind.EXPRESSION, key: expression.key })
}

function startCycling() {
  if (cycling.value || expressions.value.length === 0)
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
  <Section :title="t('model-drivers.live2d.panel.studio')" icon="i-solar:tuning-2-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else>
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.studio.intro') }}
        </p>

        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.live2d.studio.expressions', { count: expressions.length }) }}
            </span>
            <div class="flex flex-wrap items-center gap-1">
              <Button
                size="sm"
                :variant="cycling ? 'secondary' : 'ghost'"
                :icon="cycling ? 'i-solar:stop-circle-bold' : 'i-solar:play-circle-bold-duotone'"
                :disabled="expressions.length === 0"
                @click="cycling ? stopCycling(true) : startCycling()"
              >
                {{ cycling ? t('model-drivers.live2d.studio.cycle-stop') : t('model-drivers.live2d.studio.cycle') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="i-solar:undo-left-bold-duotone"
                :title="t('model-drivers.live2d.studio.clear')"
                :disabled="expressions.length === 0"
                @click="clearExpression"
              />
            </div>
          </div>

          <p v-if="hasTechnicalNames" class="text-xs text-amber-600 dark:text-amber-400">
            {{ t('model-drivers.live2d.studio.technical-hint') }}
          </p>

          <p v-if="expressions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.live2d.studio.no-expressions') }}
          </p>

          <ul v-else class="max-h-96 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
            <li
              v-for="expression in expressions"
              :key="expression.key"
              class="flex flex-col rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
            >
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  :icon="expanded === rowId('expression', expression.key) ? 'i-solar:alt-arrow-up-linear' : 'i-solar:alt-arrow-down-linear'"
                  :title="t('model-drivers.live2d.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('expression', expression.key)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 focus:ring-purple-400/60"
                  :value="expression.label"
                  :aria-label="t('model-drivers.live2d.studio.name-aria')"
                  :disabled="!canEdit"
                  @change="commitField('expression', expression.key, 'label', $event)"
                >
                <span class="w-24 shrink-0 truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500" :title="expression.key">
                  {{ expression.key }}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.live2d.studio.play')"
                  @click="auditionExpression(expression.key)"
                />
              </div>

              <div v-if="expanded === rowId('expression', expression.key)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="expression.description ?? ''"
                    :placeholder="t('model-drivers.live2d.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('expression', expression.key, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="expression.callName ?? ''"
                      :placeholder="expression.key"
                      :disabled="!canEdit"
                      @change="commitField('expression', expression.key, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="tokenFor(expression)">{{ tokenFor(expression) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.live2d.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="expression.promptNote ?? ''"
                    :placeholder="t('model-drivers.live2d.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('expression', expression.key, 'promptNote', $event)"
                  />
                </label>

                <div class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.facts') }}</span>
                  <template v-if="expression.file || (expression.params && expression.params.length > 0)">
                    <code v-if="expression.file" class="truncate text-[10px] text-neutral-500 font-mono dark:text-neutral-400" :title="expression.file">{{ expression.file }}</code>
                    <p v-if="expression.params && expression.params.length > 0" class="text-[10px] text-neutral-500 dark:text-neutral-400">
                      {{ t('model-drivers.live2d.studio.facts-params', { count: expression.params.length }) }}
                    </p>
                    <div v-if="expression.params && expression.params.length > 0" class="max-h-24 flex flex-wrap gap-1 overflow-y-auto">
                      <code
                        v-for="param in expression.params"
                        :key="param.id"
                        class="rounded bg-neutral-100 px-1 py-0.5 text-[10px] text-neutral-600 font-mono dark:bg-neutral-800 dark:text-neutral-300"
                      >
                        {{ param.id }}={{ param.value }}
                      </code>
                    </div>
                  </template>
                  <div v-else class="flex items-center gap-2">
                    <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.live2d.studio.facts-none') }}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      :disabled="!canEdit || factsBusy"
                      @click="readFacts"
                    >
                      {{ factsBusy ? t('model-drivers.live2d.studio.facts-busy') : t('model-drivers.live2d.studio.facts-read') }}
                    </Button>
                  </div>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.live2d.studio.dwell') }}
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
            {{ t('model-drivers.live2d.studio.motions', { count: motions.length }) }}
          </span>

          <p v-if="motions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.live2d.studio.no-motions') }}
          </p>

          <ul v-else class="max-h-96 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
            <li
              v-for="motion in motions"
              :key="motion.key"
              class="flex flex-col rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
            >
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  :icon="expanded === rowId('motion', motion.key) ? 'i-solar:alt-arrow-up-linear' : 'i-solar:alt-arrow-down-linear'"
                  :title="t('model-drivers.live2d.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('motion', motion.key)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 placeholder:opacity-50 focus:ring-purple-400/60"
                  :value="motion.label ?? ''"
                  :placeholder="motionDisplayName(motion)"
                  :aria-label="t('model-drivers.live2d.studio.name-aria')"
                  :disabled="!canEdit"
                  @change="commitField('motion', motion.key, 'label', $event)"
                >
                <span class="w-24 shrink-0 truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500" :title="motion.key">
                  {{ motion.key }}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.live2d.studio.play')"
                  @click="auditionMotion(motion.key)"
                />
              </div>

              <div v-if="expanded === rowId('motion', motion.key)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="motion.description ?? ''"
                    :placeholder="t('model-drivers.live2d.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('motion', motion.key, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="motion.callName ?? ''"
                      :placeholder="motion.key"
                      :disabled="!canEdit"
                      @change="commitField('motion', motion.key, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="motionTokenFor(motion)">{{ motionTokenFor(motion) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.live2d.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="motion.promptNote ?? ''"
                    :placeholder="t('model-drivers.live2d.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('motion', motion.key, 'promptNote', $event)"
                  />
                </label>

                <div class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.live2d.studio.facts') }}</span>
                  <template v-if="hasFacts(motion)">
                    <code v-if="motion.file" class="truncate text-[10px] text-neutral-500 font-mono dark:text-neutral-400" :title="motion.file">{{ motion.file }}</code>
                    <p class="text-[10px] text-neutral-500 dark:text-neutral-400">
                      <span v-if="motion.loop !== undefined">{{ t('model-drivers.live2d.studio.facts-loop') }}: {{ motion.loop ? t('model-drivers.live2d.studio.facts-yes') : t('model-drivers.live2d.studio.facts-no') }}</span>
                      <span v-if="motion.priority !== undefined" class="ml-2">{{ t('model-drivers.live2d.studio.facts-priority') }}: {{ motion.priority }}</span>
                      <span v-if="motion.fadeInTime !== undefined || motion.fadeOutTime !== undefined" class="ml-2">{{ t('model-drivers.live2d.studio.facts-fade', { in: motion.fadeInTime ?? 0, out: motion.fadeOutTime ?? 0 }) }}</span>
                    </p>
                    <code v-if="motion.sound" class="truncate text-[10px] text-neutral-500 font-mono dark:text-neutral-400" :title="motion.sound">{{ t('model-drivers.live2d.studio.facts-sound') }}: {{ motion.sound }}</code>
                  </template>
                  <div v-else class="flex items-center gap-2">
                    <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.live2d.studio.facts-none') }}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      :disabled="!canEdit || factsBusy"
                      @click="readFacts"
                    >
                      {{ factsBusy ? t('model-drivers.live2d.studio.facts-busy') : t('model-drivers.live2d.studio.facts-read') }}
                    </Button>
                  </div>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <p v-if="notice" class="text-xs text-neutral-600 dark:text-neutral-300">
          {{ notice }}
        </p>
        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.live2d.studio.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
