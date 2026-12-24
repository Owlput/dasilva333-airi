<script setup lang="ts">
/**
 * The Live2D devtools panel.
 *
 * It is declared beside the settings panels and opened by the existing `DriverPanelHost`. The model picker and
 * preview are this package's own components, so nothing here needs a host frame or the window adapter. Rows come
 * from the driver's storage; the preview registers in the driver session and receives its load cue directly.
 */
import type { ModelDriverPanelProps } from '@proj-airi/stage-renderer-sdk'

import { RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'

import Live2DMount from '../mount/Live2DMount.vue'
import Live2DPicker from '../picker/Live2DPicker.vue'

import { useLive2DDevtoolsPreview } from './devtools-preview'

const props = defineProps<ModelDriverPanelProps>()

const {
  selected,
  rows,
  readiness,
  mountId,
  setMountRef,
  log,
  mountError,
  onStateChange,
  onMountError,
  onSelect,
} = useLive2DDevtoolsPreview(props)
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="text-sm font-semibold">
          Live2D devtools
        </h2>
        <p class="text-xs text-neutral-500">
          Preview any model in this driver's storage. Model settings stay on the panel you opened from.
        </p>
      </div>
      <span class="text-xs text-neutral-400 font-mono">
        stored models: {{ rows }} · mount: {{ readiness }}
      </span>
    </div>

    <p v-if="mountError" class="rounded bg-red-500/10 p-2 text-xs text-red-300 font-mono">
      {{ mountError }}
    </p>

    <div class="relative h-64 w-full overflow-hidden border border-neutral-200 rounded-xl bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900">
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
        Pick a Live2D model below to start a preview.
      </p>
    </div>

    <details class="border border-neutral-200 rounded-xl bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900/50">
      <summary class="cursor-pointer text-xs font-medium">
        Choose a model for this preview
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
