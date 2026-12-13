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
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { AuthoredPromptInspection, StoredMMDPrompt } from '../prompt'
import type { StoredMMD, StoredMMDMotionRecord } from '../storage'

import { Button, Callout, Section } from '@proj-airi/ui'
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
  promptMotions,
  publishMMDPrompt,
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

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => stored.value !== undefined && draft.value !== stored.value.text)
const slots = computed(() => record.value?.resolvedSlots ?? [])
const motions = computed(() => record.value ? promptMotions(record.value, custom.value) : [])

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
    error.value = cause instanceof Error ? cause.message : String(cause)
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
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

onMounted(() => {
  void load()
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <Section :title="t('model-drivers.mmd.panel.prompt')" icon="i-solar:text-square-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else>
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.prompt.version') }}
            <strong v-if="stored">{{ stored.version }}</strong>
            <template v-else>
              {{ t('model-drivers.mmd.prompt.version-none') }}
            </template>
          </span>
          <span v-if="stored" class="text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.prompt.tokens', { count: stored.tokens.length }) }}
          </span>
        </div>
        <span v-if="stored" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.prompt.published-at', { time: formatDateTime(stored.publishedAt) }) }}
        </span>

        <textarea
          ref="editor"
          class="h-96 w-full resize-none rounded-lg border border-neutral-200 bg-white p-2 text-xs leading-relaxed font-mono text-neutral-800 disabled:opacity-50 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100"
          spellcheck="false"
          :value="draft"
          :readonly="!canEdit"
          :placeholder="t('model-drivers.mmd.prompt.placeholder')"
          @input="onDraftInput"
        />

        <div class="flex flex-wrap items-center gap-2">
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
          <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
            {{ t('model-drivers.mmd.prompt.unpublished') }}
          </span>
        </div>
        <p v-if="notice" class="text-xs text-neutral-600 dark:text-neutral-300">
          {{ notice }}
        </p>

        <div v-if="canEdit && (slots.length > 0 || motions.length > 0)" class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.mmd.prompt.expressions', { count: slots.length }) }}
            </span>
            <button
              v-for="slot in slots"
              :key="slot"
              type="button"
              class="rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors select-none items-center flex gap-1 flex-row bg-neutral-100 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
              @click="insertToken(expressionToken(slot))"
            >
              {{ slotLabel(slot) }}
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.mmd.prompt.motions', { count: motions.length }) }}
            </span>
            <button
              v-for="motion in motions"
              :key="motion.key"
              type="button"
              class="rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors select-none items-center flex gap-1 flex-row bg-neutral-100 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
              @click="insertToken(motionToken(motion.key))"
            >
              {{ motion.label }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.prompt.tokens-line', { count: inspection.tokens.length }) }}
          </span>
          <div class="flex flex-wrap gap-1">
            <span
              v-for="token in inspection.tokens"
              :key="token"
              class="rounded bg-emerald-500/15 px-1 text-xs text-emerald-700 font-mono dark:text-emerald-300"
            >
              {{ token }}
            </span>
          </div>

          <template v-if="inspection.unknown.length > 0">
            <span class="text-xs text-amber-600 dark:text-amber-400">
              {{ t('model-drivers.mmd.prompt.unknown') }}
            </span>
            <div class="flex flex-wrap gap-1">
              <span
                v-for="name in inspection.unknown"
                :key="`${name.kind}:${name.key}`"
                class="rounded bg-amber-500/15 px-1 text-xs text-amber-700 font-mono dark:text-amber-300"
              >
                {{ name.kind }}="{{ name.key }}"
              </span>
            </div>
          </template>

          <span class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.prompt.will-publish-hint') }}
          </span>
        </div>

        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.mmd.prompt.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
