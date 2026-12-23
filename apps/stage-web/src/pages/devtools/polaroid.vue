<script setup lang="ts">
/**
 * Dev-only route: `/devtools/polaroid`.
 *
 * The Live2D photo booth, on the driver machinery (redesign v24): the legacy `Live2DCanvas`/`Live2DModel` it
 * mounted are detached, so the page hosts the driver's own mount through `MountHost`, drives it through the
 * driver's own panels, and takes its shot through the contract's `CAPTURE` cue — no window ever touches a
 * renderer's canvas again. Since redesign v27 the page runs on the app's boot host (durable IndexedDB driver
 * store), so an imported model survives a reload and the import panel is a convenience, not a per-session ritual.
 */
import type { ModelSummary } from '@proj-airi/stage-renderer-sdk'

import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import DriverPickerHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPickerHost.vue'
import ModelImportPanel from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/ModelImportPanel.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { LIVE2D_DRIVER_ID } from '@proj-airi/model-driver-live2d'
import { CueKind, CueSource, ModelDriverPanelHostSurface, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { useModelDriverHost } from '@proj-airi/stage-ui/libs/model-drivers/host'
import { Screen } from '@proj-airi/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

/** The window's boot host (redesign v27): the same adapter the stage and Settings use; rows survive reloads. */
const driverHost = useModelDriverHost()
const adapter = computed(() => driverHost?.adapter.value)
const adapterError = computed(() => driverHost ? undefined : 'This window has no model-driver host.')
const rows = ref<ModelSummary[]>([])
const selected = ref<ModelSummary>()
const readiness = ref<RendererMountReadinessState>()
const mountHost = ref<{ mountId?: string }>()
const shotUrl = ref<string>()
const shooting = ref(false)

const mountModel = computed(() => selected.value
  ? { modelId: selected.value.modelId, profileId: selected.value.profileId }
  : null)

// Rows are durable now, so the first pull shows whatever the boot host's manager reports; import refreshes below.
watch(adapter, async (current) => {
  if (!current)
    return
  const pulled = await current.pullRows(LIVE2D_DRIVER_ID)
  if (pulled.ok) {
    rows.value = pulled.value
    selected.value ??= pulled.value[0]
  }
}, { immediate: true })

function download(href: string, name: string) {
  const link = document.createElement('a')
  link.href = href
  link.download = name
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

function onSelect(selection: { modelId: string, profileId: string }) {
  selected.value = rows.value.find(row => row.modelId === selection.modelId && row.profileId === selection.profileId)
    ?? rows.value.find(row => row.modelId === selection.modelId)
}

async function onImported() {
  const current = adapter.value
  if (!current)
    return
  const pulled = await current.pullRows(LIVE2D_DRIVER_ID)
  if (pulled.ok) {
    rows.value = pulled.value
    selected.value ??= pulled.value[0]
  }
}

function onStateChange(state: RendererMountReadinessState) {
  readiness.value = state
}

/**
 * The shot: a `CAPTURE` cue addressed to this page's own preview mount — the same shape the desktop selfie uses
 * (RendererStage), with the same ArrayBuffer guard before it becomes an image.
 */
async function handleShot() {
  const current = adapter.value
  if (!current || !selected.value || shooting.value)
    return
  shooting.value = true
  try {
    const sent = await current.cues.send({
      cues: [
        { kind: CueKind.CAPTURE },
      ],
      source: CueSource.HOST,
      override: true,
      target: {
        modelDriverId: LIVE2D_DRIVER_ID,
        surface: RendererMountSurfaceKind.PREVIEW,
        purpose: RendererMountPurpose.PREVIEW,
      },
    }, { timeoutMs: 10_000 })
    if (!sent.ok)
      return

    const settled = await sent.value.settled
    if (!settled.ok)
      return

    const captured = settled.value.results.find(result => result.status === 'resolved' && result.value.kind === CueKind.CAPTURE)
    if (!captured || captured.status !== 'resolved' || captured.value.kind !== CueKind.CAPTURE)
      return

    const data = captured.value.data
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data))
      return

    const url = URL.createObjectURL(new Blob([data], { type: captured.value.mime }))
    shotUrl.value = url
    download(url, 'polaroid.png')
  }
  finally {
    shooting.value = false
  }
}

onUnmounted(() => {
  if (shotUrl.value)
    URL.revokeObjectURL(shotUrl.value)
})
</script>

<template>
  <div flex flex-col items-center gap-4 p-4>
    <p v-if="adapterError" class="max-w-xl w-full rounded bg-red-500/10 p-2 text-xs text-red-300 font-mono">
      {{ adapterError }}
    </p>

    <div h-full w-full>
      <Screen v-slot="{ width }" relative min-h-70dvh>
        <div
          class="mx-auto overflow-hidden border-2 border-neutral-200 rounded-full dark:border-neutral-800"
          :style="{ width: `${width}px`, maxWidth: '420px', aspectRatio: '3 / 4' }"
        >
          <MountHost
            v-if="adapter && mountModel"
            ref="mountHost"
            :adapter="adapter"
            :driver-id="LIVE2D_DRIVER_ID"
            :surface="RendererMountSurfaceKind.PREVIEW"
            :purpose="RendererMountPurpose.PREVIEW"
            :model="mountModel"
            :visible="true"
            @state-change="onStateChange"
          />
          <p v-else class="p-4 text-xs text-neutral-500 font-mono">
            {{ adapter ? 'Import or pick a Live2D model to mount it.' : 'Starting the driver host…' }}
          </p>
        </div>
      </Screen>
    </div>

    <div border="2px black solid dark:white" flex items-center justify-center rounded-full p-1>
      <button
        class="h-15 w-15 md:h-18 md:w-18"
        bg="black active:neutral-950 dark:white dark:active:neutral-50"
        rounded-full outline-none transition-colors duration-200 ease-in-out
        :disabled="shooting || readiness !== RendererMountReadinessState.MODEL_LOADED"
        @click="handleShot"
      />
    </div>

    <section v-if="adapter" class="max-w-xl w-full flex flex-col gap-2">
      <h2 class="text-xs text-neutral-400 font-mono">
        rows: {{ rows.length }} · mount: {{ readiness ?? 'unmounted' }}
      </h2>
      <DriverPickerHost
        :adapter="adapter"
        :driver-id="LIVE2D_DRIVER_ID"
        :current-model-id="selected?.modelId"
        :current-profile-id="selected?.profileId"
        @select="onSelect"
      />
      <ModelImportPanel
        :adapter="adapter"
        :driver-ids="[LIVE2D_DRIVER_ID]"
        @imported="onImported"
      />
      <DriverPanelHost
        v-if="selected"
        :adapter="adapter"
        :driver-id="LIVE2D_DRIVER_ID"
        :model-id="selected.modelId"
        :profile-id="selected.profileId"
        :mount-id="mountHost?.mountId"
        :surface="RendererMountSurfaceKind.PREVIEW"
        :host-surface="ModelDriverPanelHostSurface.SETTINGS"
        :readiness="readiness ?? RendererMountReadinessState.UNMOUNTED"
      />
    </section>
  </div>
</template>
