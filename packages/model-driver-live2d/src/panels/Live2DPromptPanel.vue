<script setup lang="ts">
/**
 * The prompt panel: authoring what this driver tells the model about the avatar it is driving.
 *
 * Two different things are on screen and they must not be confused:
 *
 *   - the **stored** prompt is this driver's own copy — it mints the version and keeps the history;
 *   - the **published** pair is what AIRI holds for prompt assembly and the card.
 *
 * "Regenerate" rebuilds the text from the catalogue (the model's expressions and motions are what changed, usually);
 * "Save & publish" records authored text as the next version. Both go through `prompt.ts`, which derives the token
 * list from the text and drops tokens this model cannot perform — publishing a token list that disagrees with the
 * model is the one failure that makes the model play what the prompt does not describe (D5).
 *
 * Authoring is a text box, and a text box full of hand-written tokens has two failure modes a user cannot see: a token
 * that names nothing (dropped silently at publication), and a prompt that describes a catalogue the model no longer has.
 * So the catalogue is beside the editor as an insert palette, the pair that will be published is shown *while* typing,
 * and the names that would be dropped are listed rather than swallowed. The textarea is native because inserting at the
 * caret needs the element's selection state, which the `@proj-airi/ui` field wrappers do not expose.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { AuthoredPromptInspection, StoredLive2DPrompt } from '../prompt'
import type { StoredLive2DModel } from '../storage'

import { Button, Callout, Section } from '@proj-airi/ui'
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { expressionToken, inspectAuthoredPrompt, motionToken, publishLive2DPrompt, readStoredPrompt, saveAuthoredPrompt } from '../prompt'
import { expressionTokenName, motionDisplayName, motionTokenName } from '../storage'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredLive2DModel>()
const stored = shallowRef<StoredLive2DPrompt>()
const draft = ref('')
const error = ref<string>()
const notice = ref<string>()
const busy = ref(false)
const editor = ref<HTMLTextAreaElement>()

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => stored.value !== undefined && draft.value !== stored.value.text)
const expressions = computed(() => record.value?.expressions ?? [])
const motions = computed(() => record.value?.motions ?? [])

/** The pair publication would send for what is in the box right now, and the names it would drop. */
const inspection = computed<AuthoredPromptInspection>(() => record.value
  ? inspectAuthoredPrompt(draft.value, record.value)
  : { tokens: [], unknown: [] })

async function load() {
  error.value = undefined
  notice.value = undefined
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    if (!data.record) {
      error.value = t('model-drivers.live2d.error.model-missing', { modelId: props.modelId })
      return
    }
    if (!props.profileId) {
      error.value = t('model-drivers.live2d.prompt.no-profile')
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
    })
    stored.value = prompt
    notice.value = t('model-drivers.live2d.prompt.published', { version: prompt.version, count: prompt.tokens.length })
  }
  catch (cause) {
    notice.value = t('model-drivers.live2d.prompt.publish-failed', {
      message: cause instanceof Error
        ? cause.message
        : String(cause),
    })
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
    const prompt = await publishLive2DPrompt({
      services: props.services,
      record: record.value,
      profileId: props.profileId,
      regenerate: true,
    })
    stored.value = prompt
    draft.value = prompt.text
    notice.value = t('model-drivers.live2d.prompt.regenerated', { version: prompt.version })
  }
  catch (cause) {
    notice.value = t('model-drivers.live2d.prompt.regenerate-failed', {
      message: cause instanceof Error
        ? cause.message
        : String(cause),
    })
  }
  finally {
    busy.value = false
  }
}

/** Throw the draft away and go back to the last published text. */
function discard() {
  draft.value = stored.value?.text ?? ''
  notice.value = undefined
}

/**
 * Insert a token at the caret.
 *
 * The token is what AIRI's parser resolves verbatim, so it is inserted whole and the caret lands after it: a user
 * clicking three expressions in a row gets three tokens in a row instead of three at the end of the text. When the
 * element has never been focused (or a browser refuses to report a selection) the token is appended instead of lost.
 */
function insert(token: string) {
  if (!canEdit.value)
    return
  const element = editor.value
  const start = element?.selectionStart ?? draft.value.length
  const end = element?.selectionEnd ?? start
  draft.value = `${draft.value.slice(0, start)}${token}${draft.value.slice(end)}`
  void nextTick(() => {
    if (!element)
      return
    element.focus()
    const caret = start + token.length
    element.setSelectionRange(caret, caret)
  })
}

onMounted(() => {
  void load()
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <Section :title="t('model-drivers.live2d.panel.prompt')" icon="i-solar:document-text-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else>
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          <template v-if="stored">
            {{ t('model-drivers.live2d.prompt.stored', {
              version: stored.version,
              tokens: stored.tokens.length,
              date: new Date(stored.publishedAt).toLocaleString(),
            }) }}
          </template>
          <template v-else>
            {{ t('model-drivers.live2d.prompt.nothing') }}
          </template>
        </p>

        <div class="flex flex-col gap-3 lg:flex-row">
          <div class="min-w-0 flex flex-1 flex-col gap-1">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.live2d.prompt.editor') }}
            </span>
            <textarea
              ref="editor"
              v-model="draft"
              :placeholder="t('model-drivers.live2d.prompt.placeholder')"
              :disabled="!canEdit"
              spellcheck="false"
              :class="[
                'min-h-72 w-full resize-y rounded-lg px-2 py-1 text-xs outline-none',
                'border-2 border-neutral-100 border-solid dark:border-neutral-900',
                'transition-all duration-200 ease-in-out',
                'bg-neutral-50 font-mono shadow-sm dark:bg-neutral-950',
                'focus:border-primary-300 dark:focus:border-primary-400/50',
                'disabled:cursor-not-allowed disabled:text-neutral-400 dark:disabled:text-neutral-600',
              ]"
            />
            <span class="text-xs text-neutral-500 dark:text-neutral-400">
              {{ t('model-drivers.live2d.prompt.footnote') }}
            </span>

            <div class="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="primary"
                :disabled="!canEdit || busy || !dirty"
                @click="save"
              >
                {{ t('model-drivers.live2d.prompt.action-save') }}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                :disabled="!canEdit || busy"
                @click="regenerate"
              >
                {{ t('model-drivers.live2d.prompt.action-regenerate') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                :disabled="!canEdit || busy || !dirty"
                @click="discard"
              >
                {{ t('model-drivers.live2d.prompt.action-discard') }}
              </Button>
              <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
                {{ t('model-drivers.live2d.prompt.unsaved') }}
              </span>
              <span v-if="notice" class="text-xs text-neutral-500 dark:text-neutral-400">
                {{ notice }}
              </span>
            </div>
          </div>

          <div class="w-full flex flex-col gap-2 lg:w-64">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.live2d.prompt.palette') }}
            </span>
            <span class="text-xs text-neutral-500 dark:text-neutral-400">
              {{ t('model-drivers.live2d.prompt.palette-hint') }}
            </span>

            <p v-if="expressions.length === 0 && motions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
              {{ t('model-drivers.live2d.prompt.palette-empty') }}
            </p>

            <div v-else class="max-h-72 flex flex-col gap-2 overflow-y-auto pr-1">
              <template v-if="expressions.length > 0">
                <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">
                  {{ t('model-drivers.live2d.prompt.palette-expressions') }}
                </span>
                <div class="flex flex-wrap gap-1">
                  <Button
                    v-for="expression in expressions"
                    :key="expression.key"
                    size="sm"
                    variant="secondary"
                    :disabled="!canEdit"
                    :title="expressionToken(expressionTokenName(expression))"
                    @click="insert(expressionToken(expressionTokenName(expression)))"
                  >
                    {{ expression.label }}
                  </Button>
                </div>
              </template>

              <template v-if="motions.length > 0">
                <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">
                  {{ t('model-drivers.live2d.prompt.palette-motions') }}
                </span>
                <div class="flex flex-wrap gap-1">
                  <Button
                    v-for="motion in motions"
                    :key="motion.key"
                    size="sm"
                    variant="secondary"
                    :disabled="!canEdit"
                    :title="motionToken(motionTokenName(motion))"
                    @click="insert(motionToken(motionTokenName(motion)))"
                  >
                    {{ motionDisplayName(motion) }}
                  </Button>
                </div>
              </template>
            </div>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.live2d.prompt.will-publish', { count: inspection.tokens.length }) }}
          </span>
          <p v-if="inspection.tokens.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.live2d.prompt.tokens-empty') }}
          </p>
          <ul v-else class="flex flex-col gap-1 text-xs text-neutral-500 font-mono dark:text-neutral-400">
            <li v-for="token in inspection.tokens" :key="token">
              {{ token }}
            </li>
          </ul>

          <template v-if="inspection.unknown.length > 0">
            <span class="mt-2 text-xs text-amber-600 font-semibold dark:text-amber-400">
              {{ t('model-drivers.live2d.prompt.unknown') }}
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
            {{ t('model-drivers.live2d.prompt.will-publish-hint') }}
          </span>
        </div>

        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.live2d.prompt.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
