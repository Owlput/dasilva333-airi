<script setup lang="ts">
/**
 * The Live2D photo booth panel.
 *
 * It uses its own package's mount and asks that mount for a `CAPTURE` cue directly. No host mount, cue bus or
 * adapter is involved, and the surrounding model-settings panel remains the only frame.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import { RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { Button } from '@proj-airi/ui'
import { onBeforeUnmount, ref } from 'vue'

import Live2DMount from '../mount/Live2DMount.vue'
import Live2DPicker from '../picker/Live2DPicker.vue'

import { useLive2DDevtoolsPreview } from './devtools-preview'

const props = defineProps<ModelDriverPanelProps>()

const {
  selected,
  readiness,
  mountId,
  setMountRef,
  log,
  mountError,
  onStateChange,
  onMountError,
  onSelect,
  capture,
} = useLive2DDevtoolsPreview(props)

const shotUrl = ref<string>()
const shotError = ref<string>()
const shooting = ref(false)

function download(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

async function handleShot() {
  if (shooting.value)
    return

  shooting.value = true
  shotError.value = undefined
  try {
    const captured = await capture()
    if (!captured) {
      shotError.value = 'The preview did not return an image.'
      return
    }

    if (shotUrl.value)
      URL.revokeObjectURL(shotUrl.value)

    const source = captured.data instanceof ArrayBuffer
      ? new Uint8Array(captured.data)
      : new Uint8Array(captured.data.buffer, captured.data.byteOffset, captured.data.byteLength)
    const bytes = new Uint8Array(source)
    const url = URL.createObjectURL(new Blob([bytes], { type: captured.mime }))
    shotUrl.value = url
    download(url, 'polaroid.png')
  }
  finally {
    shooting.value = false
  }
}

onBeforeUnmount(() => {
  if (shotUrl.value)
    URL.revokeObjectURL(shotUrl.value)
})
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="text-sm font-semibold">
          Live2D photo booth
        </h2>
        <p class="text-xs text-neutral-500">
          Takes the same `CAPTURE` cue from this panel's preview mount.
        </p>
      </div>
      <span class="text-xs text-neutral-400 font-mono">
        mount: {{ readiness }} · {{ selected?.modelId ?? 'no model' }}
      </span>
    </div>

    <p v-if="mountError" class="rounded bg-red-500/10 p-2 text-xs text-red-300 font-mono">
      {{ mountError }}
    </p>

    <div class="relative h-80 w-full overflow-hidden border-2 border-neutral-200 rounded-full bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900">
      <Live2DMount
        v-if="selected?.profileId"
        :ref="setMountRef"
        :mount-id="mountId"
        :model-driver-id="props.services.modelDriverId"
        :purpose="RendererMountPurpose.PREVIEW"
        :surface="RendererMountSurfaceKind.PREVIEW"
        :paused="false"
        :visible="true"
        @state-change="onStateChange"
        @error="onMountError"
      />
      <p v-else class="p-4 text-xs text-neutral-500 font-mono">
        Pick a Live2D model below to start the photo booth.
      </p>
    </div>

    <div class="flex items-center justify-center">
      <Button
        :disabled="shooting || readiness !== RendererMountReadinessState.MODEL_LOADED"
        @click="handleShot"
      >
        {{ shooting ? 'Capturing…' : 'Take photo' }}
      </Button>
    </div>

    <p v-if="shotError" class="text-xs text-red-300 font-mono">
      {{ shotError }}
    </p>

    <img
      v-if="shotUrl"
      :src="shotUrl"
      alt="Live2D polaroid"
      class="mx-auto max-h-64 border border-neutral-200 rounded object-contain"
    >

    <details class="border border-neutral-200 rounded-xl bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900/50">
      <summary class="cursor-pointer text-xs font-medium">
        Choose a model for this photo booth
      </summary>
      <div class="mt-3">
        <Live2DPicker
          :services="props.services"
          :current-model-id="selected?.modelId"
          :current-profile-id="selected?.profileId"
          @select="onSelect"
        />
      </div>
    </details>

    <pre class="max-h-48 overflow-y-auto rounded bg-neutral-900/70 p-2 text-[11px] text-neutral-400 font-mono">{{ log.join('\n') || 'No activity yet.' }}</pre>
  </div>
</template>
