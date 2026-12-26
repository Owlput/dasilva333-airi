<script setup lang="ts">
/**
 * The host frame for a driver's own settings preview.
 *
 * The host supplies a container and the current selection. The driver component creates the raw renderer and
 * owns its lifecycle; there is no host mount id, registry entry, manager query or `readiness` prop in this path.
 * The frame forwards the driver's state/error reports to the page chrome and exposes capture for theme colour
 * extraction, the one host action that still needs a frame from the driver.
 */
import type {
  ContractFailure,
  HostServices,
  ModelDriverAdapter,
  ModelDriverId,
  ModelDriverPreviewComponent,
  ModelDriverPreviewExposed,
  RendererMountReadinessState,
} from '@proj-airi/stage-renderer-sdk'

import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { onMounted, ref, shallowRef, watch } from 'vue'

import { loadPanelPreview } from '../../../../libs/model-drivers/panel-declarations'

const props = defineProps<{
  adapter: ModelDriverAdapter
  driverId: ModelDriverId
  modelId: string
  profileId?: string
}>()

const emit = defineEmits<{
  (event: 'stateChange', state: RendererMountReadinessState): void
  (event: 'error', failure: ContractFailure): void
  (event: 'loadFailed', message: string): void
}>()

const preview = shallowRef<ModelDriverPreviewComponent>()
const previewRef = shallowRef<ModelDriverPreviewExposed>()
const services = ref<HostServices>()
const error = ref<string>()

let generation = 0

function setPreviewRef(instance: unknown): void {
  previewRef.value = (instance ?? undefined) as ModelDriverPreviewExposed | undefined
}

async function load(): Promise<void> {
  const attempt = ++generation
  error.value = undefined
  preview.value = undefined
  previewRef.value = undefined

  const entry = await props.adapter.ensureEntry(props.driverId)
  if (attempt !== generation)
    return
  if (!entry.ok) {
    error.value = entry.error.message
    emit('error', entry.error)
    return
  }

  const resolved = await loadPanelPreview(
    request => props.adapter.loadEntryModule(request),
    props.driverId,
  )
  if (attempt !== generation)
    return
  if (!resolved.ok) {
    error.value = resolved.error.message
    emit('error', resolved.error)
    return
  }
  if (!resolved.value) {
    const failure = {
      code: ContractFailureCode.INVALID_ENTRYPOINT,
      message: `Driver \`${props.driverId}\` ships no settings preview component`,
    }
    error.value = failure.message
    emit('error', failure)
    return
  }

  services.value = props.adapter.servicesFor(props.driverId)
  preview.value = resolved.value
}

async function captureFrame(): Promise<Blob | null> {
  return await previewRef.value?.captureFrame() ?? null
}

watch(() => [props.adapter, props.driverId], () => void load())

onMounted(() => void load())

defineExpose({ captureFrame })
</script>

<template>
  <div class="relative h-full w-full">
    <component
      :is="preview"
      v-if="preview && services"
      :ref="setPreviewRef"
      :model-id="modelId"
      :profile-id="profileId"
      :services="services"
      @state-change="emit('stateChange', $event)"
      @error="emit('error', $event)"
      @load-failed="emit('loadFailed', $event)"
    />
    <div v-if="error" class="absolute inset-x-2 bottom-2 z-30 rounded-lg bg-red-500/15 px-2.5 py-1.5 text-[11px] text-red-200 font-mono backdrop-blur-md">
      {{ error }}
    </div>
  </div>
</template>
