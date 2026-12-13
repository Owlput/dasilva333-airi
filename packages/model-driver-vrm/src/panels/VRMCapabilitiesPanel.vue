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

import { CueKind, CueSource } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Section } from '@proj-airi/ui'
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
const animations = computed(() => record.value ? promptAnimations(record.value, custom.value) : [])
const meshes = computed(() => record.value?.meshes ?? [])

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
    error.value = cause instanceof Error ? cause.message : String(cause)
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
  <div class="flex flex-col gap-2">
    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else>
      <p class="px-1 text-xs text-neutral-500 dark:text-neutral-400">
        {{ t('model-drivers.vrm.capabilities.readiness') }} <code>{{ props.readiness }}</code>
        <span v-if="outcome" class="ml-2 text-neutral-600 dark:text-neutral-300">· {{ outcome }}</span>
      </p>

      <Section
        :title="t('model-drivers.vrm.capabilities.expressions', { count: expressions.length })"
        icon="i-solar:emoji-funny-circle-bold-duotone"
        size="sm"
      >
        <p v-if="expressions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-expressions') }}
        </p>
        <div v-else class="flex flex-wrap gap-1">
          <Button
            v-for="expression in expressions"
            :key="expression.key"
            size="sm"
            variant="secondary"
            @click="cueExpression(expression.key)"
          >
            {{ expression.label }}
          </Button>
        </div>
      </Section>

      <Section
        :title="t('model-drivers.vrm.capabilities.animations', { count: animations.length })"
        icon="i-solar:running-round-bold-duotone"
        size="sm"
      >
        <p v-if="animations.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-animations') }}
        </p>
        <div v-else class="flex flex-wrap gap-1">
          <Button
            v-for="animation in animations"
            :key="animation.key"
            size="sm"
            variant="secondary"
            @click="cueMotion(animation.key)"
          >
            {{ animation.label }}
          </Button>
        </div>
      </Section>

      <Section
        :title="t('model-drivers.vrm.capabilities.meshes', { count: meshes.length })"
        icon="i-solar:layers-minimalistic-bold-duotone"
        size="sm"
      >
        <p v-if="meshes.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.capabilities.no-meshes') }}
        </p>
        <ul v-else class="list-disc list-inside text-xs text-neutral-500 dark:text-neutral-400">
          <li v-for="mesh in meshes" :key="mesh">
            {{ mesh }}
          </li>
        </ul>
      </Section>

      <p class="px-1 text-xs text-neutral-500 dark:text-neutral-400">
        {{ t('model-drivers.vrm.capabilities.footnote') }}
      </p>
    </template>
  </div>
</template>
