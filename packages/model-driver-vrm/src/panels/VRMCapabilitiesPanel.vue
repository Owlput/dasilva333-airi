<script setup lang="ts">
/**
 * The capability panel: what this model can do, read from the driver's own catalogue, with a one-click preview.
 *
 * A preview calls the renderer verbs the driver's own preview holds (state + direct control, P3-D36). It is
 * transient because it never commits the driver's saved appearance. There is no cue, no host readiness prop and
 * no manager query on this path: the preview component publishes its raw renderer through the driver-private
 * context.
 *
 * Three groups, one per declared vocabulary: expressions, animations (clips and custom VRMAs together — the
 * MOTION cue does not care where the clip came from), and meshes, which have no cue of their own (mesh toggling
 * is profile state, edited in the appearance panel) and are therefore listed without buttons.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { StoredVRM } from '../storage'
import type { VRMPreviewActionOutcome } from './preview-context'

import { errorMessageFrom } from '@moeru/std'
import { Button, Callout, Input, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { promptAnimations } from '../prompt'
import { loadPanelData } from './model-data'
import { previewVRMExpression, previewVRMMotion, vrmPreviewState } from './preview-context'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredVRM>()
const custom = ref<Awaited<ReturnType<typeof loadPanelData>>['custom']>([])
const error = ref<string>()
const outcome = ref<string>()
const readiness = computed(() => vrmPreviewState.value.readiness)

const expressions = computed(() => record.value?.expressions ?? [])
const animations = computed(() => record.value
  ? promptAnimations(record.value, custom.value)
  : [])
const meshes = computed(() => record.value?.meshes ?? [])
const query = ref('')

function matches(...values: Array<string | undefined>): boolean {
  const needle = query.value.trim().toLowerCase()
  return needle.length === 0 || values.some(value => value?.toLowerCase().includes(needle))
}

const filteredExpressions = computed(() => expressions.value.filter(expression =>
  matches(expression.label, expression.key)))
const filteredAnimations = computed(() => animations.value.filter(animation =>
  matches(animation.label, animation.key)))
const filteredMeshes = computed(() => meshes.value.filter(mesh => matches(mesh)))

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
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

async function preview(action: () => Promise<VRMPreviewActionOutcome>) {
  outcome.value = t('model-drivers.vrm.capabilities.sending')
  const result = await action()
  outcome.value = result.ok
    ? t('model-drivers.vrm.capabilities.applied')
    : 'reason' in result
      ? t('model-drivers.vrm.capabilities.refused', { reason: result.reason })
      : t('model-drivers.vrm.capabilities.send-failed', { message: result.error })
}

function applyExpressionPreview(key: string) {
  void preview(() => previewVRMExpression(key))
}

function previewMotion(key: string) {
  void preview(() => previewVRMMotion(key))
}

onMounted(() => {
  void load()
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.vrm.panel.capabilities')"
    icon="i-solar:magnifer-zoom-in-bold-duotone"
    :description="t('model-drivers.vrm.capabilities.description')"
  >
    <template #badges>
      <StatusBadge tone="primary" icon="i-solar:info-circle-bold">
        {{ t('model-drivers.vrm.capabilities.readiness') }} {{ readiness }}
      </StatusBadge>
      <StatusBadge v-if="outcome" tone="neutral">
        {{ outcome }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <div class="relative">
        <div class="i-solar:magnifer-linear pointer-events-none absolute left-2.5 top-1/2 text-neutral-400 -translate-y-1/2" />
        <Input
          v-model="query"
          class="pl-8"
          :placeholder="t('model-drivers.vrm.capabilities.search')"
        />
      </div>

      <SettingsGroup
        :title="t('model-drivers.vrm.capabilities.expressions', { count: expressions.length })"
        icon="i-solar:emoji-funny-circle-bold-duotone"
      >
        <p v-if="expressions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-expressions') }}
        </p>
        <p v-else-if="filteredExpressions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-results') }}
        </p>
        <div v-else class="grid grid-cols-2 gap-1.5">
          <Button
            v-for="expression in filteredExpressions"
            :key="expression.key"
            class="min-w-0 justify-start"
            size="sm"
            variant="secondary"
            icon="i-solar:play-circle-bold-duotone"
            @click="applyExpressionPreview(expression.key)"
          >
            <span class="truncate">{{ expression.label }}</span>
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.vrm.capabilities.animations', { count: animations.length })"
        icon="i-solar:running-round-bold-duotone"
      >
        <p v-if="animations.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-animations') }}
        </p>
        <p v-else-if="filteredAnimations.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-results') }}
        </p>
        <div v-else class="grid grid-cols-2 gap-1.5">
          <Button
            v-for="animation in filteredAnimations"
            :key="animation.key"
            class="min-w-0 justify-start"
            size="sm"
            variant="secondary"
            icon="i-solar:play-circle-bold-duotone"
            @click="previewMotion(animation.key)"
          >
            <span class="truncate">{{ animation.label }}</span>
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.vrm.capabilities.meshes', { count: meshes.length })"
        icon="i-solar:layers-minimalistic-bold-duotone"
      >
        <p v-if="meshes.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-meshes') }}
        </p>
        <p v-else-if="filteredMeshes.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-results') }}
        </p>
        <div v-else class="flex flex-wrap gap-1.5">
          <code
            v-for="mesh in filteredMeshes"
            :key="mesh"
            class="rounded-md bg-white px-2 py-1 text-xs text-neutral-600 font-mono ring-1 ring-neutral-200/80 dark:bg-neutral-900 dark:text-neutral-300 dark:ring-neutral-800"
          >
            {{ mesh }}
          </code>
        </div>
      </SettingsGroup>

      <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
        {{ t('model-drivers.vrm.capabilities.footnote') }}
      </p>
    </template>
  </SettingsPanel>
</template>
