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
import { Button, Callout, GhostButton, Section } from '@proj-airi/ui'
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
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function play(name: string) {
  notice.value = undefined
  const sent = await props.services.cues.send({
    cues: [{ kind: CueKind.MOTION, key: name }],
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
  const files = [...(input.files ?? [])].filter(file => /\.vmd$/i.test(file.name))
  input.value = ''
  if (files.length === 0 || !record.value || busy.value)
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
        ...(existing?.durationMs !== undefined ? { durationMs: existing.durationMs } : {}),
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
    notice.value = cause instanceof Error ? cause.message : String(cause)
  }
  finally {
    busy.value = false
  }
}

async function remove(motion: StoredMMDMotionRecord) {
  if (busy.value)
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
  <Section :title="t('model-drivers.mmd.panel.motion')" icon="i-solar:running-round-bold-duotone" size="sm">
    <div class="flex flex-col gap-3">
      <Callout v-if="error" theme="orange" :label="error" />

      <template v-else-if="hasModel">
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-neutral-600 font-semibold dark:text-neutral-300">
              {{ t('model-drivers.mmd.motion.vmds', { count: custom.length }) }}
            </span>
            <Button
              size="sm"
              variant="secondary"
              :disabled="busy"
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
          </div>
          <p v-if="custom.length === 0" class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ t('model-drivers.mmd.motion.no-vmds') }}
          </p>
          <div v-else class="flex flex-col gap-1">
            <div
              v-for="motion in custom"
              :key="motion.motionId"
              class="flex items-center justify-between gap-2 rounded-lg bg-neutral-100 px-2 py-1 dark:bg-neutral-900"
            >
              <span class="truncate text-xs text-neutral-700 dark:text-neutral-200">{{ motion.name }}</span>
              <span class="shrink-0 text-xs text-neutral-500 dark:text-neutral-400">{{ formatBytes(motion.byteSize) }}</span>
              <div class="flex shrink-0 items-center gap-1">
                <Button size="sm" variant="ghost" @click="play(motion.name)">
                  {{ t('model-drivers.mmd.motion.play') }}
                </Button>
                <GhostButton size="sm" :disabled="busy" @click="remove(motion)">
                  {{ t('model-drivers.mmd.motion.remove') }}
                </GhostButton>
              </div>
            </div>
          </div>
        </div>

        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ t('model-drivers.mmd.motion.footnote') }}
        </p>
        <p v-if="notice" class="text-xs text-neutral-600 dark:text-neutral-300">
          {{ notice }}
        </p>
      </template>
    </div>
  </Section>
</template>
