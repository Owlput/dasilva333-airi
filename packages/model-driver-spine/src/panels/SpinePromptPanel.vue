<script setup lang="ts">
/**
 * The prompt panel: authoring what this driver tells the model about the avatar it is driving.
 *
 * Two different things are on screen and they must not be confused:
 *
 *   - the **stored** prompt is this driver's own copy — it mints the version and keeps the history;
 *   - the **published** pair is what AIRI holds for prompt assembly and the card.
 *
 * "Regenerate" rebuilds the text from the catalogue (the animation table is what changes, after a first
 * mount); "Save & publish" records authored text as the next version. Both derive the token list from the
 * text and drop tokens this model cannot perform — publishing a token list that disagrees with the model is
 * the one failure that makes the model play what the prompt does not describe (D5). The palette only offers
 * names the catalogue has (P3-D41).
 */
import type { ModelDriverPanelProps, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import type { AuthoredPromptInspection, StoredSpinePrompt } from '../prompt'
import type { StoredSpine } from '../storage'

import { Button, Callout, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  buildSpinePrompt,
  emotionLabel,
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
  publishResolvedPrompt,
  publishSpinePrompt,
  readStoredPrompt,
  saveAuthoredPrompt,
} from '../prompt'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredSpine>()
const stored = shallowRef<StoredSpinePrompt>()
const draft = ref('')
const error = ref<string>()
const notice = ref<string>()
const busy = ref(false)
const promptConflict = shallowRef<ModelPromptPublication>()
let stopPromptConflict: (() => void) | undefined

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => stored.value !== undefined && draft.value !== stored.value.text)

/** What publication would send for the text in the box right now, and the names it would drop. */
const inspection = computed<AuthoredPromptInspection>(() => record.value
  ? inspectAuthoredPrompt(draft.value, record.value)
  : { tokens: [], unknown: [] })

const emotions = computed(() => record.value?.resolvedEmotions ?? [])
const animations = computed(() => record.value?.animations.map(animation => animation.name) ?? [])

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
    if (!props.profileId) {
      error.value = t('model-drivers.spine.prompt.no-profile')
      return
    }
    const current = await readStoredPrompt(props.services.storage, props.modelId, props.profileId)
    stored.value = current
    // A model with no stored prompt yet shows what activation *would* publish, so the panel is never blank-lies.
    draft.value = current?.text ?? buildSpinePrompt(data.record).text
  }
  catch (cause) {
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

async function run(action: () => Promise<StoredSpinePrompt>, message: (prompt: StoredSpinePrompt) => string): Promise<void> {
  if (!record.value || !props.profileId || busy.value)
    return
  busy.value = true
  notice.value = undefined
  try {
    stored.value = await action()
    draft.value = stored.value.text
    notice.value = message(stored.value)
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

function save(): void {
  void run(() => saveAuthoredPrompt({
    services: props.services,
    record: record.value!,
    profileId: props.profileId!,
    text: draft.value,
  }), prompt => t('model-drivers.spine.prompt.published', { version: prompt.version }))
}

function regenerate(): void {
  void run(() => publishSpinePrompt({
    services: props.services,
    record: record.value!,
    profileId: props.profileId!,
    regenerate: true,
  }), prompt => t('model-drivers.spine.prompt.regenerated', { version: prompt.version }))
}

function revertToGenerated(): void {
  if (!record.value)
    return
  draft.value = buildSpinePrompt(record.value).text
}

function insert(token: string): void {
  if (!canEdit.value)
    return
  draft.value = draft.value === ''
    ? token
    : `${draft.value}\n${token}`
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
    notice.value = t('model-drivers.spine.prompt.conflict-resolved', { version: prompt.version })
  }
  catch (cause) {
    notice.value = t('model-drivers.spine.prompt.publish-failed', {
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
    :title="t('model-drivers.spine.panel.prompt')"
    icon="i-solar:document-text-bold-duotone"
    :description="t('model-drivers.spine.prompt.description')"
  >
    <template v-if="!error && stored" #badges>
      <StatusBadge tone="primary" icon="i-solar:history-bold">
        {{ t('model-drivers.spine.prompt.version', { version: stored.version }) }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <div
        v-if="promptConflict"
        class="flex flex-col gap-2 border border-amber-500/40 rounded-xl bg-amber-500/5 p-3"
      >
        <span class="text-xs text-amber-600 font-semibold dark:text-amber-400">
          {{ t('model-drivers.spine.prompt.conflict-title') }}
        </span>
        <p class="text-xs text-neutral-600 leading-relaxed dark:text-neutral-300">
          {{ t('model-drivers.spine.prompt.conflict-description', { version: promptConflict.version }) }}
        </p>
        <pre class="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-white p-2 text-xs dark:bg-neutral-950">{{ promptConflict.text }}</pre>
        <span class="text-[11px] text-neutral-500 dark:text-neutral-400">
          {{ promptConflict.tokens.length > 0
            ? t('model-drivers.spine.prompt.conflict-tokens', { tokens: promptConflict.tokens.join(', ') })
            : t('model-drivers.spine.prompt.conflict-no-tokens') }}
        </span>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" :disabled="!canEdit || busy" @click="publishConflictCopy('card')">
            {{ t('model-drivers.spine.prompt.conflict-use-card') }}
          </Button>
          <Button size="sm" variant="secondary" :disabled="!canEdit || busy || !stored" @click="publishConflictCopy('device')">
            {{ t('model-drivers.spine.prompt.conflict-use-device') }}
          </Button>
        </div>
      </div>

      <SettingsGroup :title="t('model-drivers.spine.prompt.editor')" icon="i-solar:pen-new-square-bold-duotone">
        <textarea
          v-model="draft"
          :class="[
            'min-h-56 w-full resize-y rounded-xl p-3 text-xs leading-relaxed outline-none',
            'border border-neutral-200/80 dark:border-neutral-800/80',
            'bg-white font-mono text-neutral-800 shadow-sm dark:bg-neutral-950 dark:text-neutral-100',
            'transition-colors duration-200 ease-in-out',
            'focus:border-primary-400/60 focus:ring-2 focus:ring-primary-400/20 dark:focus:border-primary-500/50',
            'disabled:cursor-not-allowed disabled:opacity-60',
          ]"
          :disabled="!canEdit"
          spellcheck="false"
        />
      </SettingsGroup>

      <SettingsGroup :title="t('model-drivers.spine.prompt.palette')" icon="i-solar:widget-5-bold-duotone">
        <div v-if="emotions.length > 0" class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">{{ t('model-drivers.spine.prompt.expressions') }}</span>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="emotion in emotions"
              :key="emotion"
              size="sm"
              variant="secondary"
              icon="i-solar:add-circle-bold"
              :disabled="!canEdit"
              :title="emotionLabel(emotion)"
              @click="insert(expressionToken(emotion))"
            >
              {{ emotion }}
            </Button>
          </div>
        </div>
        <div v-if="animations.length > 0" class="flex flex-col gap-1.5">
          <span class="text-xs text-neutral-500 font-semibold dark:text-neutral-400">{{ t('model-drivers.spine.prompt.animations') }}</span>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="name in animations"
              :key="name"
              size="sm"
              variant="secondary"
              icon="i-solar:add-circle-bold"
              :disabled="!canEdit"
              @click="insert(motionToken(name))"
            >
              {{ name }}
            </Button>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.spine.prompt.tokens')"
        icon="i-solar:code-square-bold-duotone"
        :description="t('model-drivers.spine.prompt.will-publish-hint')"
      >
        <div v-if="inspection.tokens.length > 0" class="flex flex-wrap gap-1.5">
          <code
            v-for="token in inspection.tokens"
            :key="token"
            class="rounded-md bg-white px-2 py-1 text-[11px] text-neutral-600 font-mono ring-1 ring-neutral-200/80 dark:bg-neutral-900 dark:text-neutral-300 dark:ring-neutral-800"
          >
            {{ token }}
          </code>
        </div>
        <p v-else class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.spine.prompt.tokens-empty') }}
        </p>
        <template v-if="inspection.unknown.length > 0">
          <span class="text-xs text-amber-600 font-semibold dark:text-amber-400">
            {{ t('model-drivers.spine.prompt.unknown') }}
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
        {{ t('model-drivers.spine.prompt.read-only') }}
      </p>
    </template>

    <template v-if="!error" #footer>
      <Button
        size="sm"
        variant="primary"
        :disabled="!canEdit || busy"
        @click="save"
      >
        {{ t('model-drivers.spine.prompt.action-save') }}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        :disabled="!canEdit || busy"
        @click="regenerate"
      >
        {{ t('model-drivers.spine.prompt.action-regenerate') }}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        :disabled="!canEdit || busy"
        @click="revertToGenerated"
      >
        {{ t('model-drivers.spine.prompt.action-revert') }}
      </Button>
      <StatusBadge v-if="dirty" tone="warning" icon="i-solar:pen-bold">
        {{ t('model-drivers.spine.prompt.unsaved') }}
      </StatusBadge>
      <p v-if="notice" class="w-full text-xs text-neutral-500 dark:text-neutral-400">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
