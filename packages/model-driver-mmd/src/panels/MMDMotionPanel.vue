<script setup lang="ts">
/**
 * The motion panel: what this model can play, and what the user has bolted on.
 *
 * One source, because the format says so: a PMX carries no animation clips, so every motion this model has is
 * an imported VMD from the driver's own catalogue (`model.{id}.motion.{mid}`). The list works before anything
 * is mounted because the names come from storage, not from a live rig.
 *
 * A play button sends a **transient** MOTION cue (`persistent: false`), the same contract rule as the
 * capabilities panel: a panel never writes the renderer's saved state (RFC 0002 §11). The cue reaches
 * whichever mount is showing the model; a window with no mount settles `no-target` and the panel says so.
 *
 * VMD import is driver-side on purpose: the host's import panel deals in *models*, and a motion file is a
 * companion of one this driver already stores — the bytes go under this driver's key and the prompt is
 * republished so the new motion name reaches the model card's acting instructions (D-10). This mirrors the
 * legacy host, which imported VMDs into `mmd-motion-{uuid}`; the difference is that the driver keys them under
 * the model that plays them, so a second model cannot collide with the first's motion names.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import type { StoredMMD, StoredMMDMotionRecord } from '../storage'

import { CueKind, CueSource } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout, SettingsGroup, SettingsPanel, StatusBadge } from '@proj-airi/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { publishMMDPrompt } from '../prompt'
import { listMotionRecords, readMotionRecord, removeMotion, writeMotionBytes, writeMotionRecord } from '../storage'
import { loadPanelData } from './model-data'

const props = defineProps<ModelDriverPanelProps>()

const { t } = useI18n()

const record = shallowRef<StoredMMD>()
const custom = ref<StoredMMDMotionRecord[]>([])
const error = ref<string>()
const notice = ref<string>()
const busy = ref(false)
const fileInput = ref<HTMLInputElement>()

const hasModel = computed(() => record.value !== undefined)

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
    error.value = cause instanceof Error
      ? cause.message
      : String(cause)
  }
}

async function play(name: string) {
  notice.value = undefined
  const sent = await props.services.cues.send({
    cues: [
      { kind: CueKind.MOTION, key: name },
    ],
    source: CueSource.USER,
    override: true,
    persistent: false,
    target: { modelDriverId: props.services.modelDriverId },
  })
  if (!sent.ok) {
    notice.value = t('model-drivers.mmd.motion.send-failed', { message: sent.error.message })
    return
  }
  const settled = await sent.value.settled
  if (!settled.ok) {
    notice.value = t('model-drivers.mmd.motion.settlement-failed', { message: settled.error.message })
    return
  }
  const refused = settled.value.results.find(result => result.status === 'rejected')
  notice.value = refused && refused.status === 'rejected'
    ? t('model-drivers.mmd.motion.refused', { reason: refused.reason })
    : t('model-drivers.mmd.motion.playing')
}

/**
 * The motion id derived from a name, collision-free within this model.
 *
 * Dots are excluded (P3-D24: keys are dot-separated namespaces, and an id carrying one would break the
 * `model.{id}.motion.{mid}` scan). A repeated import of the same name replaces that motion rather than
 * appending `(2)` — the user re-picked the file, so the new bytes are the edit.
 */
function motionIdFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'motion'
}

async function onFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [
    ...(input.files ?? []),
  ].filter(file => /\.vmd$/i.test(file.name))
  input.value = ''
  if (files.length === 0 || !record.value || busy.value || props.readOnly)
    return
  busy.value = true
  notice.value = undefined
  try {
    for (const file of files) {
      const name = file.name.replace(/\.vmd$/i, '')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const motionId = motionIdFor(name)
      const existing = await readMotionRecord(props.services.storage, props.modelId, motionId)
      await writeMotionBytes(props.services.storage, props.modelId, motionId, bytes)
      await writeMotionRecord(props.services.storage, props.modelId, {
        motionId,
        name,
        byteSize: file.size,
        createdAt: existing?.createdAt ?? Date.now(),
        ...(existing?.durationMs !== undefined
          ? { durationMs: existing.durationMs }
          : {}),
      })
    }
    custom.value = await listMotionRecords(props.services.storage, props.modelId)
    // The published prompt names every motion this model has; a VMD that is not in it cannot be asked for (D-10).
    // The catalogue changed, so this is a rebuild (`regenerate`), not the stored-pair republish of activation.
    if (props.profileId) {
      await publishMMDPrompt({
        services: props.services,
        record: record.value,
        profileId: props.profileId,
        custom: custom.value,
        regenerate: true,
      })
    }
    notice.value = t('model-drivers.mmd.motion.imported', { count: files.length })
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

async function remove(motion: StoredMMDMotionRecord) {
  if (busy.value || props.readOnly)
    return
  busy.value = true
  notice.value = undefined
  try {
    await removeMotion(props.services.storage, props.modelId, motion.motionId)
    custom.value = await listMotionRecords(props.services.storage, props.modelId)
    if (props.profileId && record.value) {
      await publishMMDPrompt({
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
    :title="t('model-drivers.mmd.panel.motion')"
    icon="i-solar:running-round-bold-duotone"
    :description="t('model-drivers.mmd.motion.description')"
  >
    <template v-if="hasModel && !error" #badges>
      <StatusBadge tone="neutral" icon="i-solar:folder-with-files-bold-duotone">
        {{ t('model-drivers.mmd.motion.vmds', { count: custom.length }) }}
      </StatusBadge>
    </template>

    <Callout v-if="error" theme="orange" :label="error" />

    <template v-else-if="hasModel">
      <SettingsGroup
        :title="t('model-drivers.mmd.motion.vmds', { count: custom.length })"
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
            {{ t('model-drivers.mmd.motion.import') }}
          </Button>
          <input
            ref="fileInput"
            type="file"
            accept=".vmd"
            multiple
            class="hidden"
            @change="onFiles"
          >
        </template>

        <p v-if="custom.length === 0" class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
          {{ t('model-drivers.mmd.motion.no-vmds') }}
        </p>
        <div v-else class="flex flex-col gap-1.5">
          <div
            v-for="motion in custom"
            :key="motion.motionId"
            class="flex items-center gap-2 rounded-lg bg-white px-2.5 py-2 ring-1 ring-neutral-200/70 dark:bg-neutral-900/70 dark:ring-neutral-800/70"
          >
            <div class="i-solar:music-note-2-bold-duotone shrink-0 text-sm text-primary-500" />
            <span class="min-w-0 flex-1 truncate text-xs text-neutral-700 font-medium dark:text-neutral-200">{{ motion.name }}</span>
            <span class="shrink-0 text-[11px] text-neutral-400 font-mono">{{ formatBytes(motion.byteSize) }}</span>
            <Button
              size="sm"
              variant="ghost"
              icon="i-solar:play-circle-bold-duotone"
              :title="t('model-drivers.mmd.motion.play')"
              :aria-label="`${t('model-drivers.mmd.motion.play')} ${motion.name}`"
              @click="play(motion.name)"
            />
            <Button
              size="sm"
              variant="ghost"
              icon="i-solar:trash-bin-trash-bold-duotone"
              :title="t('model-drivers.mmd.motion.remove')"
              :aria-label="`${t('model-drivers.mmd.motion.remove')} ${motion.name}`"
              :disabled="busy || props.readOnly"
              @click="remove(motion)"
            />
          </div>
        </div>
      </SettingsGroup>

      <p class="text-xs text-neutral-500 leading-relaxed dark:text-neutral-400">
        {{ t('model-drivers.mmd.motion.footnote') }}
      </p>
    </template>

    <template v-if="!error && notice" #footer>
      <p class="text-xs text-neutral-600 dark:text-neutral-300">
        {{ notice }}
      </p>
    </template>
  </SettingsPanel>
</template>
