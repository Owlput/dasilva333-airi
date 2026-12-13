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
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { AuthoredPromptInspection, StoredSpinePrompt } from '../prompt'
import type { StoredSpine } from '../storage'

import { Button, Callout, Section } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import {
  buildSpinePrompt,
  emotionLabel,
  expressionToken,
  inspectAuthoredPrompt,
  motionToken,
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
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function run(action: () => Promise<StoredSpinePrompt>, message: string): Promise<void> {
  if (!record.value || !props.profileId || busy.value)
    return
  busy.value = true
  notice.value = undefined
  try {
    stored.value = await action()
    draft.value = stored.value.text
    notice.value = message
  }
  catch (cause) {
    notice.value = cause instanceof Error ? cause.message : String(cause)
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
  }), t('model-drivers.spine.prompt.published'))
}

function regenerate(): void {
  void run(() => publishSpinePrompt({
    services: props.services,
    record: record.value!,
    profileId: props.profileId!,
    regenerate: true,
  }), t('model-drivers.spine.prompt.regenerated'))
}

function revertToGenerated(): void {
  if (!record.value)
    return
  draft.value = buildSpinePrompt(record.value).text
}

function insert(token: string): void {
  if (!canEdit.value)
    return
  draft.value = draft.value === '' ? token : `${draft.value}\n${token}`
}

onMounted(() => void load())
watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <Section :title="t('model-drivers.spine.prompt.title')" icon="i-solar:document-text-bold-duotone" size="sm">
    <div class="flex flex-col gap-4">
      <p class="text-xs text-neutral-500 dark:text-neutral-400">
        {{ t('model-drivers.spine.prompt.description') }}
      </p>
      <Callout v-if="error" tone="danger">
        {{ error }}
      </Callout>

      <template v-else>
        <textarea
          v-model="draft"
          class="min-h-40 w-full border border-neutral-300 rounded-md bg-white p-2 text-xs font-mono dark:border-neutral-700 dark:bg-neutral-900"
          :disabled="!canEdit"
          spellcheck="false"
        />

        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center gap-1">
            <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.prompt.expressions') }}</span>
            <Button
              v-for="emotion in emotions"
              :key="emotion"
              size="sm"
              variant="secondary"
              :disabled="!canEdit"
              :title="emotionLabel(emotion)"
              @click="insert(expressionToken(emotion))"
            >
              {{ emotion }}
            </Button>
          </div>
          <div class="flex flex-wrap items-center gap-1">
            <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.prompt.animations') }}</span>
            <Button
              v-for="name in animations"
              :key="name"
              size="sm"
              variant="secondary"
              :disabled="!canEdit"
              @click="insert(motionToken(name))"
            >
              {{ name }}
            </Button>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <Button
            size="sm"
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
          <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
            {{ t('model-drivers.spine.prompt.unsaved') }}
          </span>
          <span v-if="stored" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.spine.prompt.version', { version: stored.version }) }}
          </span>
        </div>

        <div class="flex flex-col gap-1">
          <template v-if="inspection.tokens.length > 0">
            <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ t('model-drivers.spine.prompt.tokens') }}</span>
            <div class="flex flex-wrap gap-1">
              <span
                v-for="token in inspection.tokens"
                :key="token"
                class="rounded bg-emerald-500/15 px-1 text-xs text-emerald-700 font-mono dark:text-emerald-300"
              >
                {{ token }}
              </span>
            </div>
          </template>
          <template v-if="inspection.unknown.length > 0">
            <span class="text-xs text-amber-600 dark:text-amber-400">
              {{ t('model-drivers.spine.prompt.unknown') }}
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
            {{ t('model-drivers.spine.prompt.will-publish-hint') }}
          </span>
        </div>

        <p v-if="notice" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ notice }}
        </p>

        <p v-if="props.readOnly" class="text-xs text-neutral-500">
          {{ t('model-drivers.spine.prompt.read-only') }}
        </p>
      </template>
    </div>
  </Section>
</template>
