<script setup lang="ts">
/**
 * The prompt panel: authoring what this driver tells the model about the avatar it is driving.
 *
 * Two different things are on screen and they must not be confused:
 *
 *   - the **stored** prompt is this driver's own copy — it mints the version and keeps the history;
 *   - the **published** pair is what AIRI holds for prompt assembly and the card.
 *
 * "Regenerate" rebuilds the text from the catalogue (resolved slots and imported VMDs are what change,
 * usually); "Save & publish" records authored text as the next version. Both go through `prompt.ts`, which
 * derives the token list from the text and drops tokens this model cannot perform — publishing a token list
 * that disagrees with the model is the one failure that makes the model play what the prompt does not describe
 * (D5). The palette only offers names the catalogue has (P3-D41).
 */
import type { ModelDriverPanelProps, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { AuthoredPromptInspection, StoredMMDPrompt } from '../prompt'
import type { StoredMMD, StoredMMDMotionRecord } from '../storage'

import { Button, Callout, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
  promptMotions,
  publishMMDPrompt,
  publishResolvedPrompt,
  readStoredPrompt,
  saveAuthoredPrompt,
  slotLabel,
} from '../prompt'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredMMD>()
const custom = ref<StoredMMDMotionRecord[]>([])
const stored = shallowRef<StoredMMDPrompt>()
const draft = ref('')
const error = ref<string>()
const notice = ref<string>()
const busy = ref(false)
const editor = ref<HTMLTextAreaElement>()
const promptConflict = shallowRef<ModelPromptPublication>()
let stopPromptConflict: (() => void) | undefined

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => stored.value !== undefined && draft.value !== stored.value.text)
const slots = computed(() => record.value?.resolvedSlots ?? [])
const motions = computed(() => record.value
  ? promptMotions(record.value, custom.value)
  : [])

/** The pair publication would send for what is in the box right now, and the names it would drop. */
const inspection = computed<AuthoredPromptInspection>(() => record.value
  ? inspectAuthoredPrompt(draft.value, record.value, custom.value)
  : { tokens: [], unknown: [] })

async function load() {
  error.value = undefined
  notice.value = undefined
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    custom.value = data.custom
    if (!data.record) {
      error.value = t('model-drivers.mmd.error.model-missing', { modelId: props.modelId })
      return
    }
    if (!props.profileId) {
      error.value = t('model-drivers.mmd.prompt.no-profile')
      return
    }
    const current = await readStoredPrompt(props.services.storage, props.modelId, props.profileId)
    stored.value = current
    draft.value = current?.text ?? ''
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

async function save() {
  if (!canEdit.value || !props.profileId || !record.value || busy.value)
    return
  busy.value = true
  notice.value = undefined
  try {
    const prompt = await saveAuthoredPrompt({
      services: props.services,
      record: record.value,
      profileId: props.profileId,
      text: draft.value,
      custom: custom.value,
    })
    stored.value = prompt
    draft.value = prompt.text
    notice.value = prompt.tokens.length === 0
      ? t('model-drivers.mmd.prompt.saved-no-tokens')
      : t('model-drivers.mmd.prompt.saved', { version: prompt.version, tokens: prompt.tokens.length })
  }
  catch (cause) {
    notice.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
  finally {
    busy.value = false
  }
}

async function regenerate() {
  if (!canEdit.value || !props.profileId || !record.value || busy.value)
    return
  busy.value = true
  notice.value = undefined
  try {
    const prompt = await publishMMDPrompt({
      services: props.services,
      record: record.value,
      profileId: props.profileId,
      custom: custom.value,
      regenerate: true,
    })
    stored.value = prompt
    draft.value = prompt.text
    notice.value = t('model-drivers.mmd.prompt.regenerated', { version: prompt.version, tokens: prompt.tokens.length })
  }
  catch (cause) {
    notice.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
  finally {
    busy.value = false
  }
}

function insertToken(token: string) {
  const element = editor.value
  if (!element) {
    draft.value = `${draft.value}${token} `
    return
  }
  const start = element.selectionStart ?? draft.value.length
  const end = element.selectionEnd ?? start
  draft.value = `${draft.value.slice(0, start)}${token} ${draft.value.slice(end)}`
  void nextTick(() => {
    const caret = start + token.length + 1
    element.focus()
    element.setSelectionRange(caret, caret)
  })
}

function onDraftInput(event: Event) {
  draft.value = (event.target as HTMLTextAreaElement).value
}

const formatDateTime = (value: number) => new Date(value).toLocaleString()

/** The driver's prompt UI receives the conflict through the same prompt service it publishes with. */
function onPromptConflict(publication: ModelPromptPublication | undefined) {
  if (!publication) {
    promptConflict.value = undefined
    return
  }
  if (publication.modelId === props.modelId && publication.profileId === props.profileId)
    promptConflict.value = publication
}

/** Publish one of the two copies the conflict shows; a version above both overwrites it. */
async function publishConflictCopy(copy: 'card' | 'device') {
  const conflict = promptConflict.value
  const source = copy === 'card'
    ? conflict
    : stored.value
  if (!conflict || !source || !props.profileId || !record.value || busy.value || !canEdit.value)
    return
  busy.value = true
  notice.value = undefined
  try {
    const prompt = await publishResolvedPrompt({
      services: props.services,
      modelId: props.modelId,
      profileId: props.profileId,
      text: source.text,
      tokens: [...source.tokens],
      conflictVersion: conflict.version,
    })
    stored.value = prompt
    draft.value = prompt.text
    promptConflict.value = undefined
    notice.value = t('model-drivers.mmd.prompt.conflict-resolved', { version: prompt.version })
  }
  catch (cause) {
    notice.value = t('model-drivers.mmd.prompt.publish-failed', {
      message: cause instanceof Error
        ? cause.message
        : String(cause),
    })
  }
  finally {
    busy.value = false
  }
}

onMounted(() => {
  void load()
  stopPromptConflict = props.services.prompt.promptConflict?.(onPromptConflict)
})
onBeforeUnmount(() => stopPromptConflict?.())

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.mmd.panel.prompt')"
    icon="i-solar:document-text-bold-duotone"
    :description="t('model-drivers.mmd.prompt.description')"
  >
    <template v-if="!error && stored" #badges>
      <StatusBadge tone="primary" icon="i-solar:history-bold">
        {{ t('model-drivers.mmd.prompt.version') }} {{ stored.version }}
      </StatusBadge>
      <StatusBadge tone="neutral">
        {{ t('model-drivers.mmd.prompt.tokens', { count: stored.tokens.length }) }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <div
        v-if="promptConflict"
        class="flex flex-col gap-2 border border-amber-500/40 rounded-xl bg-amber-500/5 p-3"
      >
        <span class="text-xs text-amber-600 font-semibold dark:text-amber-400">
          {{ t('model-drivers.mmd.prompt.conflict-title') }}
        </span>
        <p class="text-xs text-neutral-600 leading-relaxed dark:text-neutral-300">
          {{ t('model-drivers.mmd.prompt.conflict-description', { version: promptConflict.version }) }}
        </p>
        <pre class="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-white p-2 text-xs dark:bg-neutral-950">{{ promptConflict.text }}</pre>
        <span class="text-[11px] text-neutral-500 dark:text-neutral-400">
          {{ promptConflict.tokens.length > 0
            ? t('model-drivers.mmd.prompt.conflict-tokens', { tokens: promptConflict.tokens.join(', ') })
            : t('model-drivers.mmd.prompt.conflict-no-tokens') }}
        </span>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" :disabled="!canEdit || busy" @click="publishConflictCopy('card')">
            {{ t('model-drivers.mmd.prompt.conflict-use-card') }}
          </Button>
          <Button size="sm" variant="secondary" :disabled="!canEdit || busy || !stored" @click="publishConflictCopy('device')">
            {{ t('model-drivers.mmd.prompt.conflict-use-device') }}
          </Button>
        </div>
      </div>

      <p class="flex items-start gap-2 text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
        <span class="i-solar:clock-circle-bold-duotone mt-0.5 shrink-0 text-sm" />
        <span v-if="stored">
          {{ t('model-drivers.mmd.prompt.published-at', { time: formatDateTime(stored.publishedAt) }) }}
        </span>
        <span v-else>
          {{ t('model-drivers.mmd.prompt.version-none') }}
        </span>
      </p>

      <SettingsGroup :title="t('model-drivers.mmd.prompt.editor')" icon="i-solar:pen-new-square-bold-duotone">
        <textarea
          ref="editor"
          :class="[
            'min-h-64 w-full resize-y rounded-xl p-3 text-xs leading-relaxed outline-none',
            'border border-neutral-200/80 dark:border-neutral-800/80',
            'bg-white font-mono text-neutral-800 shadow-sm dark:bg-neutral-950 dark:text-neutral-100',
            'transition-colors duration-200 ease-in-out',
            'focus:border-primary-400/60 focus:ring-2 focus:ring-primary-400/20 dark:focus:border-primary-500/50',
            'disabled:cursor-not-allowed disabled:opacity-60',
          ]"
          spellcheck="false"
          :value="draft"
          :readonly="!canEdit"
          :placeholder="t('model-drivers.mmd.prompt.placeholder')"
          @input="onDraftInput"
        />
      </SettingsGroup>

      <SettingsGroup
        v-if="slots.length > 0 || motions.length > 0"
        :title="t('model-drivers.mmd.prompt.palette')"
        icon="i-solar:widget-5-bold-duotone"
      >
        <div v-if="slots.length > 0" class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">
            {{ t('model-drivers.mmd.prompt.expressions', { count: slots.length }) }}
          </span>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="slot in slots"
              :key="slot"
              size="sm"
              variant="secondary"
              icon="i-solar:add-circle-bold"
              :disabled="!canEdit"
              @click="insertToken(expressionToken(slot))"
            >
              {{ slotLabel(slot) }}
            </Button>
          </div>
        </div>

        <div v-if="motions.length > 0" class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">
            {{ t('model-drivers.mmd.prompt.motions', { count: motions.length }) }}
          </span>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="motion in motions"
              :key="motion.key"
              size="sm"
              variant="secondary"
              icon="i-solar:add-circle-bold"
              :disabled="!canEdit"
              @click="insertToken(motionToken(motion.key))"
            >
              {{ motion.label }}
            </Button>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.prompt.tokens-line', { count: inspection.tokens.length })"
        icon="i-solar:code-square-bold-duotone"
        :description="t('model-drivers.mmd.prompt.will-publish-hint')"
      >
        <p v-if="inspection.tokens.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.prompt.tokens-empty') }}
        </p>
        <div v-else class="flex flex-wrap gap-1.5">
          <code
            v-for="token in inspection.tokens"
            :key="token"
            class="rounded-md bg-white px-2 py-1 text-[11px] text-neutral-600 font-mono ring-1 ring-neutral-200/80 dark:bg-neutral-900 dark:text-neutral-300 dark:ring-neutral-800"
          >
            {{ token }}
          </code>
        </div>

        <template v-if="inspection.unknown.length > 0">
          <span class="text-xs text-amber-600 font-semibold dark:text-amber-400">
            {{ t('model-drivers.mmd.prompt.unknown') }}
          </span>
          <div class="flex flex-wrap gap-1">
            <span
              v-for="name in inspection.unknown"
              :key="`${name.kind}:${name.key}`"
              class="rounded-md bg-amber-500/15 px-2 py-1 text-xs text-amber-700 font-mono dark:text-amber-300"
            >
              {{ name.kind }}="{{ name.key }}"
            </span>
          </div>
        </template>
      </SettingsGroup>

      <p v-if="props.readOnly" class="text-xs text-neutral-500">
        {{ t('model-drivers.mmd.prompt.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
      <Button
        size="sm"
        variant="primary"
        :disabled="!canEdit || busy || draft === stored?.text"
        @click="save"
      >
        {{ t('model-drivers.mmd.prompt.action-save') }}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit || busy"
        @click="regenerate"
      >
        {{ t('model-drivers.mmd.prompt.action-regenerate') }}
      </Button>
      <StatusBadge v-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.mmd.prompt.unpublished') }}
      </StatusBadge>
      <p v-if="notice" class="w-full text-xs text-neutral-600 dark:text-neutral-300">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
