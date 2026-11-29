<script setup lang="ts">
/**
 * The prompt panel: the driver's prompt authorship, which is the reason a prompt-capable driver ships a panel
 * (D-11: "own the format's settings UI, model list **and prompt authoring**").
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
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { StoredLive2DPrompt } from '../prompt'
import type { StoredLive2DModel } from '../storage'

import { Button, Callout, FieldInput, Section } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { publishLive2DPrompt, readStoredPrompt, saveAuthoredPrompt } from '../prompt'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredLive2DModel>()
const stored = shallowRef<StoredLive2DPrompt>()
const draft = ref('')
const error = ref<string>()
const notice = ref<string>()
const busy = ref(false)

const canEdit = computed(() => !props.readOnly && props.profileId !== undefined)
const dirty = computed(() => stored.value !== undefined && draft.value !== stored.value.text)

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
    })
    stored.value = prompt
    notice.value = t('model-drivers.live2d.prompt.published', { version: prompt.version, count: prompt.tokens.length })
  }
  catch (cause) {
    notice.value = t('model-drivers.live2d.prompt.publish-failed', { message: cause instanceof Error ? cause.message : String(cause) })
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
    notice.value = t('model-drivers.live2d.prompt.regenerate-failed', { message: cause instanceof Error ? cause.message : String(cause) })
  }
  finally {
    busy.value = false
  }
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

        <FieldInput
          v-model="draft"
          :single-line="false"
          :label="t('model-drivers.live2d.prompt.editor')"
          :description="t('model-drivers.live2d.prompt.footnote')"
          :placeholder="t('model-drivers.live2d.prompt.placeholder')"
          :disabled="!canEdit"
          input-class="min-h-56 font-mono"
        />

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
          <span v-if="dirty" class="text-xs text-amber-600 dark:text-amber-400">
            {{ t('model-drivers.live2d.prompt.unsaved') }}
          </span>
          <span v-if="notice" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ notice }}
          </span>
        </div>

        <div v-if="stored && stored.tokens.length > 0" class="flex flex-col gap-1">
          <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
            {{ t('model-drivers.live2d.prompt.tokens-heading') }}
          </span>
          <ul class="flex flex-col gap-1 text-xs text-neutral-500 font-mono dark:text-neutral-400">
            <li v-for="token in stored.tokens" :key="token">
              {{ token }}
            </li>
          </ul>
        </div>
      </template>
    </div>
  </Section>
</template>
