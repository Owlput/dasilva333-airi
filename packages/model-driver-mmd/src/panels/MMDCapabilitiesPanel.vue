<script setup lang="ts">
/**
 * The capability panel: what this model can do, read from the driver's own catalogue, with a one-click preview.
 *
 * A preview is a **transient** cue (`persistent: false`): the contract is explicit that a panel must not change
 * the renderer's saved state, and a preview that persisted would silently rewrite the user's appearance. The cue
 * goes out on the shared channel addressed to this driver, so it reaches whichever mount is showing the model —
 * the panel never addresses a mount, because mount identity is not part of a cue target (§9.2).
 *
 * Three groups, one per vocabulary this driver answers: expressions (a button per raw morph, labelled with the
 * slot it resolved to — the cue accepts both names), VMD motions, and materials, which have no cue of their own
 * (opacity is profile state, edited in the appearance panel) and are therefore listed without buttons. Gaze
 * bone presence shows as a readiness line because a rig without 左目/右目 silently never looks at you.
 */
import type { Cue, ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { StoredMMD } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { CueKind, CueSource } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, Input, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { promptMotions, slotLabel } from '../prompt'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredMMD>()
const custom = ref<Awaited<ReturnType<typeof loadPanelData>>['custom']>([])
const error = ref<string>()
const outcome = ref<string>()

const morphs = computed(() => record.value?.morphs ?? [])
const motions = computed(() => record.value
  ? promptMotions(record.value, custom.value)
  : [])
const materials = computed(() => record.value?.materials ?? [])
const hasEyes = computed(() => record.value !== undefined && record.value.gazeBones.some(bone => bone === '左目' || bone === '右目' || bone === '両目'))
const query = ref('')

function matches(...values: Array<string | undefined>): boolean {
  const needle = query.value.trim().toLowerCase()
  return needle.length === 0 || values.some(value => value?.toLowerCase().includes(needle))
}

const filteredMorphs = computed(() => morphs.value.filter(morph =>
  matches(morph.slot
    ? slotLabel(morph.slot)
    : morph.name, morph.name, morph.slot)))
const filteredMotions = computed(() => motions.value.filter(motion => matches(motion.label, motion.key)))
const filteredMaterials = computed(() => materials.value.filter(material => matches(material)))

async function load() {
  error.value = undefined
  try {
    const data = await loadPanelData(props.services, props.modelId, props.profileId)
    record.value = data.record
    custom.value = data.custom
    if (!data.record)
      error.value = t('model-drivers.mmd.error.model-missing', { modelId: props.modelId })
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

async function preview(cue: Cue) {
  outcome.value = t('model-drivers.mmd.capabilities.sending')
  const sent = await props.services.cues.send({
    cues: [cue],
    source: CueSource.USER,
    override: true,
    // Transient by contract: a panel never writes the renderer's saved state (RFC 0002 section 11).
    persistent: false,
    target: { modelDriverId: props.services.modelDriverId },
  })

  if (!sent.ok) {
    outcome.value = t('model-drivers.mmd.capabilities.send-failed', { message: sent.error.message })
    return
  }

  const settled = await sent.value.settled
  if (!settled.ok) {
    outcome.value = t('model-drivers.mmd.capabilities.settlement-failed', { message: settled.error.message })
    return
  }

  const refused = settled.value.results.find(result => result.status === 'rejected')
  outcome.value = refused && refused.status === 'rejected'
    ? t('model-drivers.mmd.capabilities.refused', { reason: refused.reason })
    : t('model-drivers.mmd.capabilities.applied')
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
    :title="t('model-drivers.mmd.panel.capabilities')"
    icon="i-solar:magnifer-zoom-in-bold-duotone"
    :description="t('model-drivers.mmd.capabilities.description')"
  >
    <template #badges>
      <StatusBadge tone="primary" icon="i-solar:info-circle-bold">
        {{ t('model-drivers.mmd.capabilities.readiness') }} {{ props.readiness }}
      </StatusBadge>
      <StatusBadge
        v-if="record"
        :tone="hasEyes ? 'success' : 'warning'"
        :icon="hasEyes ? 'i-solar:eye-bold' : 'i-solar:eye-closed-bold'"
      >
        {{ hasEyes ? t('model-drivers.mmd.capabilities.gaze-yes') : t('model-drivers.mmd.capabilities.gaze-no') }}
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
          :placeholder="t('model-drivers.mmd.capabilities.search')"
        />
      </div>

      <SettingsGroup
        :title="t('model-drivers.mmd.capabilities.expressions', { count: morphs.length })"
        icon="i-solar:emoji-funny-circle-bold-duotone"
      >
        <p v-if="morphs.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.capabilities.no-expressions') }}
        </p>
        <p v-else-if="filteredMorphs.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.capabilities.no-results') }}
        </p>
        <div v-else class="grid grid-cols-2 gap-1.5">
          <Button
            v-for="morph in filteredMorphs"
            :key="morph.name"
            class="min-w-0 justify-start"
            size="sm"
            variant="secondary"
            icon="i-solar:play-circle-bold-duotone"
            @click="cueExpression(morph.slot ?? morph.name)"
          >
            <span class="truncate">{{ morph.slot ? slotLabel(morph.slot) : morph.name }}</span>
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.capabilities.motions', { count: motions.length })"
        icon="i-solar:running-round-bold-duotone"
      >
        <p v-if="motions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.capabilities.no-motions') }}
        </p>
        <p v-else-if="filteredMotions.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.capabilities.no-results') }}
        </p>
        <div v-else class="grid grid-cols-2 gap-1.5">
          <Button
            v-for="motion in filteredMotions"
            :key="motion.key"
            class="min-w-0 justify-start"
            size="sm"
            variant="secondary"
            icon="i-solar:play-circle-bold-duotone"
            @click="cueMotion(motion.key)"
          >
            <span class="truncate">{{ motion.label }}</span>
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.mmd.capabilities.materials', { count: materials.length })"
        icon="i-solar:layers-minimalistic-bold-duotone"
      >
        <p v-if="materials.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.capabilities.no-materials') }}
        </p>
        <p v-else-if="filteredMaterials.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.capabilities.no-results') }}
        </p>
        <div v-else class="flex flex-wrap gap-1.5">
          <code
            v-for="material in filteredMaterials"
            :key="material"
            class="rounded-md bg-white px-2 py-1 text-xs text-neutral-600 font-mono ring-1 ring-neutral-200/80 dark:bg-neutral-900 dark:text-neutral-300 dark:ring-neutral-800"
          >
            {{ material }}
          </code>
        </div>
      </SettingsGroup>

      <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
        {{ t('model-drivers.mmd.capabilities.footnote') }}
      </p>
    </template>
  </SettingsPanel>
</template>
