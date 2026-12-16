<script setup lang="ts">
/**
 * The Studio panel: this model's vocabulary, annotated by the user and auditioned on the live mount.
 *
 * The VRM port of the Live2D Studio's idea, shaped by what a VRM actually is: three catalogues instead of two —
 * expressions, the file's own animation clips, and the custom VRMAs imported under this model — and the row
 * fields are the four names an ACT token can carry (human name, human note, the name the model quotes, the note
 * the model reads). There is no archive to re-read for facts here: a VRM's manipulation detail lives in the
 * binary the view already parsed, so the "how it works" block honestly shows what the record knows — the clip's
 * `clip#N` handle and measured duration, a VRMA's file name and size.
 *
 * A field commits on blur, one durable write, and generated prompts follow the rename while an authored prompt
 * is never overwritten (`./studio`). Previews are transient (`persistent: false`); unmounting stops a running
 * expression cycle.
 */
import type { Cue, ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { StoredVRM, StoredVRMA, StoredVRMExpression } from '../storage'
import type { StudioAnnotationFields } from './studio'

import { CueKind, CueSource, ResetScope } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Section, SelectTab } from '@proj-airi/ui'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { animationTokenName, expressionTokenName, vrmaDisplayName, vrmaTokenName } from '../annotations'
import { loadPanelData } from './model-data'
import { commitStudioAnnotationEdit } from './studio'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredVRM>()
const custom = ref<StoredVRMA[]>([])
const error = ref<string>()
const notice = ref<string>()
const canEdit = computed(() => !props.readOnly)

const expressions = computed(() => record.value?.expressions ?? [])
const animations = computed(() => record.value?.animations ?? [])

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
      error.value = t('model-drivers.vrm.error.model-missing', { modelId: props.modelId })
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
    notice.value = t('model-drivers.vrm.studio.send-failed', { message: sent.error.message })
    return
  }
  const settled = await sent.value.settled
  if (!settled.ok) {
    notice.value = t('model-drivers.vrm.studio.send-failed', { message: settled.error.message })
    return
  }
  const refused = settled.value.results.find(result => result.status === 'rejected')
  notice.value = refused && refused.status === 'rejected'
    ? t('model-drivers.vrm.studio.refused', { reason: refused.reason })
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
 * A refused write (conflict, unknown key) reloads so the inputs show the stored truth rather than whatever was
 * typed at refusal time; a written one adopts the returned records directly.
 */
async function commit(kind: AnnotationKind, key: string, patch: StudioAnnotationFields) {
  if (!canEdit.value)
    return
  error.value = undefined
  notice.value = undefined
  const outcome = await commitStudioAnnotationEdit(props.services, props.modelId, { kind, key, ...patch })
  if (!outcome.ok) {
    error.value = outcome.error === 'call-name-conflict'
      ? t('model-drivers.vrm.studio.conflict', { name: outcome.conflictKey ?? '' })
      : outcome.error === 'unknown-key'
        ? t('model-drivers.vrm.studio.error.unknown-key')
        : t('model-drivers.vrm.error.model-missing', { modelId: props.modelId })
    await load()
    return
  }
  record.value = outcome.record
  custom.value = outcome.custom
  notice.value = outcome.changed
    ? t('model-drivers.vrm.studio.saved')
    : undefined
}

function commitField(kind: AnnotationKind, key: string, field: keyof StudioAnnotationFields, event: Event) {
  void commit(kind, key, {
    [field]: inputValue(event),
  } as StudioAnnotationFields)
}

/** The published token a row would produce right now, shown so the name and its wire form are never a mystery. */
function emotionTokenFor(expression: StoredVRMExpression): string {
  return `<|ACT:emotion="${expressionTokenName(expression)}"|>`
}

function motionTokenForName(name: string): string {
  return `<|ACT:motion="${name}"|>`
}

function formatDuration(ms?: number): string | undefined {
  return ms === undefined
    ? undefined
    : `${(ms / 1000).toFixed(1)}s`
}

/** The auto-cycle: play every face in turn on the live mount. */
const cycling = ref(false)
const dwellMs = ref<number>(1800)
const dwellOptions = computed(() => [
  {
    value: 900,
    label: t('model-drivers.vrm.studio.dwell-fast'),
  },
  {
    value: 1800,
    label: t('model-drivers.vrm.studio.dwell-normal'),
  },
  {
    value: 3200,
    label: t('model-drivers.vrm.studio.dwell-slow'),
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
  <Section :title="t('model-drivers.vrm.panel.studio')" icon="i-solar:tuning-2-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else>
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.studio.intro') }}
        </p>

        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.vrm.studio.expressions', { count: expressions.length }) }}
            </span>
            <div class="flex flex-wrap items-center gap-1">
              <Button
                size="sm"
                :variant="cycling ? 'secondary' : 'ghost'"
                :icon="cycling ? 'i-solar:stop-circle-bold' : 'i-solar:play-circle-bold-duotone'"
                :disabled="expressions.length === 0"
                @click="cycling ? stopCycling(true) : startCycling()"
              >
                {{ cycling ? t('model-drivers.vrm.studio.cycle-stop') : t('model-drivers.vrm.studio.cycle') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="i-solar:undo-left-bold-duotone"
                :title="t('model-drivers.vrm.studio.clear')"
                :disabled="expressions.length === 0"
                @click="clearExpression"
              />
            </div>
          </div>

          <p v-if="expressions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.vrm.studio.no-expressions') }}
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
                  :title="t('model-drivers.vrm.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('expression', expression.key)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 focus:ring-purple-400/60"
                  :value="expression.label"
                  :aria-label="t('model-drivers.vrm.studio.name-aria')"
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
                  :title="t('model-drivers.vrm.studio.play')"
                  @click="auditionExpression(expression.key)"
                />
              </div>

              <div v-if="expanded === rowId('expression', expression.key)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="expression.description ?? ''"
                    :placeholder="t('model-drivers.vrm.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('expression', expression.key, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="expression.callName ?? ''"
                      :placeholder="expression.key"
                      :disabled="!canEdit"
                      @change="commitField('expression', expression.key, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="emotionTokenFor(expression)">{{ emotionTokenFor(expression) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.vrm.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="expression.promptNote ?? ''"
                    :placeholder="t('model-drivers.vrm.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('expression', expression.key, 'promptNote', $event)"
                  />
                </label>
              </div>
            </li>
          </ul>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.vrm.studio.dwell') }}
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
            {{ t('model-drivers.vrm.studio.animations', { count: animations.length }) }}
          </span>

          <p v-if="animations.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.vrm.studio.no-animations') }}
          </p>

          <ul v-else class="max-h-96 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
            <li
              v-for="animation in animations"
              :key="animation.key"
              class="flex flex-col rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
            >
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  :icon="expanded === rowId('animation', animation.key) ? 'i-solar:alt-arrow-up-linear' : 'i-solar:alt-arrow-down-linear'"
                  :title="t('model-drivers.vrm.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('animation', animation.key)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 focus:ring-purple-400/60"
                  :value="animation.label"
                  :aria-label="t('model-drivers.vrm.studio.name-aria')"
                  :disabled="!canEdit"
                  @change="commitField('animation', animation.key, 'label', $event)"
                >
                <span class="w-24 shrink-0 truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500" :title="animation.key">
                  {{ animation.key }}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.vrm.studio.play')"
                  @click="auditionMotion(animation.key)"
                />
              </div>

              <div v-if="expanded === rowId('animation', animation.key)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="animation.description ?? ''"
                    :placeholder="t('model-drivers.vrm.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('animation', animation.key, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="animation.callName ?? ''"
                      :placeholder="animation.label"
                      :disabled="!canEdit"
                      @change="commitField('animation', animation.key, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="motionTokenForName(animationTokenName(animation))">{{ motionTokenForName(animationTokenName(animation)) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.vrm.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="animation.promptNote ?? ''"
                    :placeholder="t('model-drivers.vrm.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('animation', animation.key, 'promptNote', $event)"
                  />
                </label>

                <div class="flex flex-wrap gap-2 text-[10px] text-neutral-500 dark:text-neutral-400">
                  <span>{{ t('model-drivers.vrm.studio.facts-source') }}: <code class="font-mono">{{ animation.key }}</code></span>
                  <span v-if="formatDuration(animation.durationMs)">{{ t('model-drivers.vrm.studio.facts-duration') }}: {{ formatDuration(animation.durationMs) }}</span>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.vrm.studio.vrmas', { count: custom.length }) }}
          </span>

          <p v-if="custom.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.vrm.studio.no-vrmas') }}
          </p>

          <ul v-else class="max-h-96 flex flex-col overflow-y-auto pr-1" :class="{ 'opacity-50': !canEdit }">
            <li
              v-for="vrma in custom"
              :key="vrma.vrmaId"
              class="flex flex-col rounded px-1 py-0.5 hover:bg-neutral-100/50 dark:hover:bg-neutral-800/50"
            >
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  :icon="expanded === rowId('vrma', vrma.vrmaId) ? 'i-solar:alt-arrow-up-linear' : 'i-solar:alt-arrow-down-linear'"
                  :title="t('model-drivers.vrm.studio.annotate')"
                  :disabled="!canEdit"
                  @click="toggleRow('vrma', vrma.vrmaId)"
                />
                <input
                  class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 outline-none ring-1 ring-transparent dark:text-neutral-100 placeholder:opacity-50 focus:ring-purple-400/60"
                  :value="vrma.label ?? ''"
                  :placeholder="vrmaDisplayName(vrma)"
                  :aria-label="t('model-drivers.vrm.studio.name-aria')"
                  :disabled="!canEdit"
                  @change="commitField('vrma', vrma.vrmaId, 'label', $event)"
                >
                <span class="w-24 shrink-0 truncate text-[10px] text-neutral-400 font-mono dark:text-neutral-500" :title="vrma.name">
                  {{ vrma.name }}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="i-solar:play-circle-bold-duotone"
                  :title="t('model-drivers.vrm.studio.play')"
                  @click="auditionMotion(vrma.name)"
                />
              </div>

              <div v-if="expanded === rowId('vrma', vrma.vrmaId)" class="flex flex-col gap-2 px-2 py-2">
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.human-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="vrma.description ?? ''"
                    :placeholder="t('model-drivers.vrm.studio.human-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('vrma', vrma.vrmaId, 'description', $event)"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.call-name') }}</span>
                  <div class="flex items-center gap-2">
                    <input
                      class="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-neutral-800 font-mono outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                      :value="vrma.callName ?? ''"
                      :placeholder="vrma.name"
                      :disabled="!canEdit"
                      @change="commitField('vrma', vrma.vrmaId, 'callName', $event)"
                    >
                    <code class="max-w-40 shrink-0 truncate text-[10px] text-neutral-400 dark:text-neutral-500" :title="motionTokenForName(vrmaTokenName(vrma))">{{ motionTokenForName(vrmaTokenName(vrma)) }}</code>
                  </div>
                  <span class="text-[10px] text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.vrm.studio.call-name-hint') }}</span>
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">{{ t('model-drivers.vrm.studio.prompt-note') }}</span>
                  <textarea
                    class="min-h-12 w-full resize-y rounded-md bg-transparent px-1.5 py-1 text-xs text-neutral-800 outline-none ring-1 ring-neutral-200 dark:text-neutral-100 dark:ring-neutral-700 focus:ring-purple-400/60"
                    :value="vrma.promptNote ?? ''"
                    :placeholder="t('model-drivers.vrm.studio.prompt-note-placeholder')"
                    :disabled="!canEdit"
                    rows="2"
                    @change="commitField('vrma', vrma.vrmaId, 'promptNote', $event)"
                  />
                </label>

                <div class="flex flex-wrap gap-2 text-[10px] text-neutral-500 dark:text-neutral-400">
                  <span>{{ t('model-drivers.vrm.studio.facts-file') }}: <code class="font-mono">{{ vrma.name }}</code></span>
                  <span>{{ t('model-drivers.vrm.studio.facts-size') }}: {{ Math.round(vrma.byteSize / 1024) }} KB</span>
                  <span v-if="formatDuration(vrma.durationMs)">{{ t('model-drivers.vrm.studio.facts-duration') }}: {{ formatDuration(vrma.durationMs) }}</span>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <p v-if="notice" class="text-xs text-neutral-600 dark:text-neutral-300">
          {{ notice }}
        </p>
        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.vrm.studio.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
