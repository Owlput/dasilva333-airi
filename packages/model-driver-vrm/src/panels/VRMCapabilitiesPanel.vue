<script setup lang="ts">
/**
 * The capability panel: what this model can do, read from the driver's own catalogue, with a one-click preview.
 *
 * A preview is a **transient** cue (`persistent: false`): the contract is explicit that a panel must not change
 * the renderer's saved state, and a preview that persisted would silently rewrite the user's appearance. The cue
 * goes out on the shared channel addressed to this driver, so it reaches whichever mount is showing the model —
 * the panel never addresses a mount, because mount identity is not part of a cue target (§9.2).
 *
 * Three groups, one per declared vocabulary: expressions, animations (clips and custom VRMAs together — the
 * MOTION cue does not care where the clip came from), and meshes, which have no cue of their own (mesh toggling
 * is profile state, edited in the appearance panel) and are therefore listed without buttons.
 */
import type { Cue, ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { StoredVRM } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { CueKind, CueSource } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Input, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { promptAnimations } from '../prompt'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredVRM>()
const custom = ref<Awaited<ReturnType<typeof loadPanelData>>['custom']>([])
const error = ref<string>()
const outcome = ref<string>()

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

async function preview(cue: Cue) {
  outcome.value = t('model-drivers.vrm.capabilities.sending')
  const sent = await props.services.cues.send({
    cues: [cue],
    source: CueSource.USER,
    override: true,
    // Transient by contract: a panel never writes the renderer's saved state (RFC 0002 section 11).
    persistent: false,
    target: { modelDriverId: props.services.modelDriverId },
  })

  if (!sent.ok) {
    outcome.value = t('model-drivers.vrm.capabilities.send-failed', { message: sent.error.message })
    return
  }

  const settled = await sent.value.settled
  if (!settled.ok) {
    outcome.value = t('model-drivers.vrm.capabilities.settlement-failed', { message: settled.error.message })
    return
  }

  const refused = settled.value.results.find(result => result.status === 'rejected')
  outcome.value = refused && refused.status === 'rejected'
    ? t('model-drivers.vrm.capabilities.refused', { reason: refused.reason })
    : t('model-drivers.vrm.capabilities.applied')
}

function cueExpression(key: string) {
  void preview({ kind: CueKind.EXPRESSION, key })
}

function cueMotion(key: string) {
  void preview({ kind: CueKind.MOTION, key })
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
        {{ t('model-drivers.vrm.capabilities.readiness') }} {{ props.readiness }}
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
            @click="cueExpression(expression.key)"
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
            @click="cueMotion(animation.key)"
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
