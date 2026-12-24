<script setup lang="ts">
/**
 * The motion panel: what this VRM can do, and what the user has bolted on.
 *
 * Two sources, one list. The glTF clips come from the model record — the labels were read from the file at
 * import, so the panel works before anything is mounted — and the custom VRMAs come from the driver's own
 * catalogue (`model.{id}.vrma.*`), which this panel imports into and removes from.
 *
 * A play button sends a **transient** MOTION cue (`persistent: false`), the same contract rule as the
 * capabilities panel: a panel never writes the renderer's saved state (RFC 0002 §11). The cue reaches
 * whichever mount is showing the model; a window with no mount settles `no-target` and the panel says so.
 *
 * VRMA import is driver-side on purpose: the host's import panel deals in *models*, and a motion file is a
 * companion of one this driver already stores — the bytes go under this driver's key and the prompt is
 * republished so the new motion name reaches the model card's acting instructions (D-10).
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { VRMMotionEngine } from '../settings'
import type { StoredVRM, StoredVRMA } from '../storage'

import { errorMessageFrom } from '@moeru/std'
import { CueKind, CueSource } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, SelectTab, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import VRMFlowMDMPlayground from './VRMFlowMDMPlayground.vue'

import { publishVRMPrompt } from '../prompt'
import { DEFAULT_MOTION_SETTINGS, readMotionSettings, writeMotionSettings } from '../settings'
import { listVrmaRecords, readVrmaRecord, removeVrma, writeVrmaBytes, writeVrmaRecord } from '../storage'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredVRM>()
const custom = ref<StoredVRMA[]>([])
const error = ref<string>()
const notice = ref<string>()
const busy = ref(false)
const fileInput = ref<HTMLInputElement>()

const clips = computed(() => record.value?.animations ?? [])
const hasModel = computed(() => record.value !== undefined)

// The engine choice is this driver's own record (`settings.motion`): the host never picks one.
const chosenEngine = ref<VRMMotionEngine>(DEFAULT_MOTION_SETTINGS.engine)
const engine = computed<VRMMotionEngine>({
  get: () => chosenEngine.value,
  set: (value) => {
    chosenEngine.value = value
    void persistEngine(value)
  },
})
const engineOptions = computed(() => [
  {
    value: 'procedural',
    label: t('model-drivers.vrm.motion.engine-procedural'),
  },
  {
    value: 'flowmdm',
    label: t('model-drivers.vrm.motion.engine-flowmdm'),
  },
])

async function persistEngine(value: VRMMotionEngine) {
  try {
    await writeMotionSettings(props.services, { engine: value }, { engine: value })
  }
  catch (cause) {
    error.value = errorMessageFrom(cause) ?? (String(cause))
  }
}

async function load() {
  error.value = undefined
  try {
    chosenEngine.value = (await readMotionSettings(props.services)).engine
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

async function play(label: string) {
  notice.value = undefined
  const sent = await props.services.cues.send({
    cues: [
      { kind: CueKind.MOTION, key: label },
    ],
    source: CueSource.USER,
    override: true,
    persistent: false,
    target: { modelDriverId: props.services.modelDriverId },
  })
  if (!sent.ok) {
    notice.value = t('model-drivers.vrm.motion.send-failed', { message: sent.error.message })
    return
  }
  const settled = await sent.value.settled
  if (!settled.ok) {
    notice.value = t('model-drivers.vrm.motion.settlement-failed', { message: settled.error.message })
    return
  }
  const refused = settled.value.results.find(result => result.status === 'rejected')
  notice.value = refused && refused.status === 'rejected'
    ? t('model-drivers.vrm.motion.refused', { reason: refused.reason })
    : t('model-drivers.vrm.motion.playing')
}

/**
 * The vrma id derived from a name, collision-free within this model.
 *
 * Dots are excluded (P3-D24: keys are dot-separated namespaces, and an id carrying one would break the
 * `model.{id}.vrma.{vid}` scan). A repeated import of the same name replaces that motion rather than
 * appending `(2)` — the user re-picked the file, so the new bytes are the edit.
 */
function vrmaIdFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'motion'
}

async function onFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [
    ...(input.files ?? []),
  ].filter(file => /\.vrma$/i.test(file.name))
  input.value = ''
  if (files.length === 0 || !record.value || busy.value || props.readOnly)
    return
  busy.value = true
  notice.value = undefined
  try {
    for (const file of files) {
      const name = file.name.replace(/\.vrma$/i, '')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const vrmaId = vrmaIdFor(name)
      const existing = await readVrmaRecord(props.services.storage, props.modelId, vrmaId)
      await writeVrmaBytes(props.services.storage, props.modelId, vrmaId, bytes)
      await writeVrmaRecord(props.services.storage, props.modelId, {
        vrmaId,
        name,
        byteSize: file.size,
        createdAt: existing?.createdAt ?? Date.now(),
      })
    }
    custom.value = await listVrmaRecords(props.services.storage, props.modelId)
    // The published prompt names every motion this model has; a VRMA that is not in it cannot be asked for (D-10).
    // The catalogue changed, so this is a rebuild (`regenerate`), not the stored-pair republish of activation.
    if (props.profileId) {
      await publishVRMPrompt({
        services: props.services,
        record: record.value,
        profileId: props.profileId,
        custom: custom.value,
        regenerate: true,
      })
    }
    notice.value = t('model-drivers.vrm.motion.imported', { count: files.length })
  }
  catch (cause) {
    notice.value = errorMessageFrom(cause) ?? (String(cause))
  }
  finally {
    busy.value = false
  }
}

async function remove(vrma: StoredVRMA) {
  if (busy.value || props.readOnly)
    return
  busy.value = true
  notice.value = undefined
  try {
    await removeVrma(props.services.storage, props.modelId, vrma.vrmaId)
    custom.value = await listVrmaRecords(props.services.storage, props.modelId)
    if (props.profileId && record.value) {
      await publishVRMPrompt({
        services: props.services,
        record: record.value,
        profileId: props.profileId,
        custom: custom.value,
        regenerate: true,
      })
    }
  }
  finally {
    busy.value = false
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

onMounted(() => {
  void load()
})

watch(() => [props.modelId, props.profileId], () => void load())
</script>

<template>
  <SettingsPanel
    :title="t('model-drivers.vrm.panel.motion')"
    icon="i-solar:running-round-bold-duotone"
    :description="t('model-drivers.vrm.motion.description')"
  >
    <template v-if="hasModel && !error" #badges>
      <StatusBadge tone="neutral" icon="i-solar:folder-with-files-bold-duotone">
        {{ t('model-drivers.vrm.motion.vrmas', { count: custom.length }) }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else-if="hasModel">
      <SettingsGroup
        :title="t('model-drivers.vrm.motion.engine')"
        icon="i-solar:settings-bold-duotone"
        :description="t('model-drivers.vrm.motion.engine-hint')"
      >
        <SelectTab v-model="engine" :options="engineOptions" size="sm" :disabled="props.readOnly" />
      </SettingsGroup>

      <VRMFlowMDMPlayground :services="props.services" :read-only="props.readOnly" />

      <SettingsGroup
        :title="t('model-drivers.vrm.motion.clips', { count: clips.length })"
        icon="i-solar:play-circle-bold-duotone"
      >
        <p v-if="clips.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.motion.no-clips') }}
        </p>
        <div v-else class="grid grid-cols-2 gap-1.5">
          <Button
            v-for="clip in clips"
            :key="clip.key"
            class="min-w-0 justify-start"
            size="sm"
            variant="secondary"
            icon="i-solar:play-circle-bold-duotone"
            @click="play(clip.label)"
          >
            <span class="truncate">{{ clip.label }}</span>
          </Button>
        </div>
      </SettingsGroup>

      <SettingsGroup
        :title="t('model-drivers.vrm.motion.vrmas', { count: custom.length })"
        icon="i-solar:folder-with-files-bold-duotone"
      >
        <template #actions>
          <Button
            size="sm"
            variant="secondary"
            icon="i-solar:upload-square-bold-duotone"
            :disabled="busy || props.readOnly"
            @click="fileInput?.click()"
          >
            {{ t('model-drivers.vrm.motion.import') }}
          </Button>
          <input
            ref="fileInput"
            type="file"
            accept=".vrma"
            multiple
            class="hidden"
            @change="onFiles"
          >
        </template>

        <p v-if="custom.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.vrm.motion.no-vrmas') }}
        </p>
        <div v-else class="flex flex-col gap-1.5">
          <div
            v-for="vrma in custom"
            :key="vrma.vrmaId"
            class="flex items-center gap-2 rounded-lg bg-white px-2.5 py-2 ring-1 ring-neutral-200/70 dark:bg-neutral-900/70 dark:ring-neutral-800/70"
          >
            <div class="i-solar:music-note-2-bold-duotone shrink-0 text-sm text-primary-500" />
            <span class="min-w-0 flex-1 truncate text-xs text-neutral-700 font-medium dark:text-neutral-200">{{ vrma.name }}</span>
            <span class="shrink-0 text-[11px] text-neutral-400 font-mono">{{ formatBytes(vrma.byteSize) }}</span>
            <Button
              size="sm"
              variant="ghost"
              icon="i-solar:play-circle-bold-duotone"
              :title="t('model-drivers.vrm.motion.play')"
              :aria-label="`${t('model-drivers.vrm.motion.play')} ${vrma.name}`"
              @click="play(vrma.name)"
            />
            <Button
              size="sm"
              variant="ghost"
              icon="i-solar:trash-bin-trash-bold-duotone"
              :title="t('model-drivers.vrm.motion.remove')"
              :aria-label="`${t('model-drivers.vrm.motion.remove')} ${vrma.name}`"
              :disabled="busy || props.readOnly"
              @click="remove(vrma)"
            />
          </div>
        </div>
      </SettingsGroup>

      <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
        {{ t('model-drivers.vrm.motion.footnote') }}
      </p>
    </template>

    <template v-if="!error && notice" #footer>
      <p class="text-xs text-neutral-600 dark:text-neutral-300">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
