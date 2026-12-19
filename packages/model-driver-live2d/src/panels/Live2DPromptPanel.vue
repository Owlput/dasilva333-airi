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
import type { ModelDriverPanelProps, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { AuthoredPromptInspection, StoredLive2DPrompt } from '../prompt'
import type { StoredLive2DModel } from '../storage'

import { Button, Callout, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { expressionToken, inspectAuthoredPrompt, motionToken, publishLive2DPrompt, publishResolvedPrompt, readStoredPrompt, saveAuthoredPrompt } from '../prompt'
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
const promptConflict = shallowRef<ModelPromptPublication>()
let stopPromptConflict: (() => void) | undefined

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
    notice.value = t('model-drivers.live2d.prompt.conflict-resolved', { version: prompt.version })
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

onMounted(() => {
  void load()
  stopPromptConflict = props.services.prompt.promptConflict?.(onPromptConflict)
})
onBeforeUnmount(() => stopPromptConflict?.())

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.live2d.panel.prompt')"
    icon="i-solar:document-text-bold-duotone"
    :description="t('model-drivers.live2d.prompt.description')"
  >
    <template v-if="stored && !error" #badges>
      <StatusBadge tone="primary" icon="i-solar:history-bold">
        {{ t('model-drivers.live2d.prompt.version', { version: stored.version }) }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <div
        v-if="promptConflict"
        class="flex flex-col gap-2 border border-amber-500/40 rounded-xl bg-amber-500/5 p-3"
      >
        <span class="text-xs text-amber-600 font-semibold dark:text-amber-400">
          {{ t('model-drivers.live2d.prompt.conflict-title') }}
        </span>
        <p class="text-xs text-neutral-600 leading-relaxed dark:text-neutral-300">
          {{ t('model-drivers.live2d.prompt.conflict-description', { version: promptConflict.version }) }}
        </p>
        <pre class="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-white p-2 text-xs dark:bg-neutral-950">{{ promptConflict.text }}</pre>
        <span class="text-[11px] text-neutral-500 dark:text-neutral-400">
          {{ promptConflict.tokens.length > 0
            ? t('model-drivers.live2d.prompt.conflict-tokens', { tokens: promptConflict.tokens.join(', ') })
            : t('model-drivers.live2d.prompt.conflict-no-tokens') }}
        </span>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" :disabled="!canEdit || busy" @click="publishConflictCopy('card')">
            {{ t('model-drivers.live2d.prompt.conflict-use-card') }}
          </Button>
          <Button size="sm" variant="secondary" :disabled="!canEdit || busy || !stored" @click="publishConflictCopy('device')">
            {{ t('model-drivers.live2d.prompt.conflict-use-device') }}
          </Button>
        </div>
      </div>

      <p class="flex items-start gap-2 text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
        <span class="i-solar:clock-circle-bold-duotone mt-0.5 shrink-0 text-sm" />
        <span>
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
        </span>
      </p>

      <SettingsGroup :title="t('model-drivers.live2d.prompt.editor')" icon="i-solar:pen-new-square-bold-duotone">
        <textarea
          ref="editor"
          v-model="draft"
          :placeholder="t('model-drivers.live2d.prompt.placeholder')"
          :disabled="!canEdit"
          spellcheck="false"
          :class="[
            'min-h-64 w-full resize-y rounded-xl p-3 text-xs leading-relaxed outline-none',
            'border border-neutral-200/80 dark:border-neutral-800/80',
            'bg-white font-mono text-neutral-800 shadow-sm dark:bg-neutral-950 dark:text-neutral-100',
            'transition-colors duration-200 ease-in-out',
            'focus:border-primary-400/60 focus:ring-2 focus:ring-primary-400/20 dark:focus:border-primary-500/50',
            'disabled:cursor-not-allowed disabled:opacity-60',
          ]"
        />
        <span class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
          {{ t('model-drivers.live2d.prompt.footnote') }}
        </span>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.live2d.prompt.palette')"
        icon="i-solar:widget-5-bold-duotone"
        :description="t('model-drivers.live2d.prompt.palette-hint')"
      >
        <p v-if="expressions.length === 0 && motions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.prompt.palette-empty') }}
        </p>

        <div v-else class="max-h-64 flex flex-col gap-3 overflow-y-auto pr-1">
          <template v-if="expressions.length > 0">
            <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">
              {{ t('model-drivers.live2d.prompt.palette-expressions') }}
            </span>
            <div class="flex flex-wrap gap-1.5">
              <Button
                v-for="expression in expressions"
                :key="expression.key"
                size="sm"
                variant="secondary"
                icon="i-solar:add-circle-bold"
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
            <div class="flex flex-wrap gap-1.5">
              <Button
                v-for="motion in motions"
                :key="motion.key"
                size="sm"
                variant="secondary"
                icon="i-solar:add-circle-bold"
                :disabled="!canEdit"
                :title="motionToken(motionTokenName(motion))"
                @click="insert(motionToken(motionTokenName(motion)))"
              >
                {{ motionDisplayName(motion) }}
              </Button>
            </div>
          </template>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.live2d.prompt.will-publish', { count: inspection.tokens.length })"
        icon="i-solar:code-square-bold-duotone"
        :description="t('model-drivers.live2d.prompt.will-publish-hint')"
      >
        <p v-if="inspection.tokens.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.live2d.prompt.tokens-empty') }}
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
            {{ t('model-drivers.live2d.prompt.unknown') }}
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
        {{ t('model-drivers.live2d.prompt.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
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
      <StatusBadge v-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.live2d.prompt.unsaved') }}
      </StatusBadge>
      <p v-if="notice" class="w-full text-xs text-neutral-500 dark:text-neutral-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
