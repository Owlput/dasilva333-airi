<script setup lang="ts">
/**
 * Dev-only route: `/devtools/live2d`.
 *
 * The Live2D playground, on the driver machinery (redesign v24). What the page *tests* moved into the driver:
 * mount via `MountHost`, model choice via the driver's own picker, and motion/expression/appearance controls via
 * `DriverPanelHost` — no legacy canvas, no legacy display-model store.
 *
 * NOTICE: the DSL bench this page hosted (dispatch group, VarFloats heap, intimacy, pending choices — reads of the
 * legacy `Live2DModel` VM introspection) has no driver equivalent: the DSL VM was never ported into
 * `model-driver-live2d`, and neither the SDK nor AIRI may gain a new interface for it (redesign v24 rule). The
 * capability is the driver's to build first; until then the section is gone, tracked in rosetta.
 */
import type { ModelDriverAdapter, ModelSummary } from '@proj-airi/stage-renderer-sdk'

import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import DriverPickerHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPickerHost.vue'
import ModelImportPanel from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/ModelImportPanel.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'
import { LIVE2D_DRIVER_ID } from '@proj-airi/model-driver-live2d'
import { ModelDriverPanelHostSurface, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { computed, onMounted, ref, shallowRef } from 'vue'
import { startDevDriverHost } from '../../libs/model-drivers/dev-host'

const adapter = shallowRef<ModelDriverAdapter>()
const hostError = ref<string>()
const rows = ref<ModelSummary[]>([])
const selected = ref<ModelSummary>()
const readiness = ref<RendererMountReadinessState>(RendererMountReadinessState.UNMOUNTED)
const mountHost = ref<{ mountId?: string }>()
const log = ref<string[]>([])

const mountModel = computed(() => selected.value
  ? { modelId: selected.value.modelId, profileId: selected.value.profileId }
  : null)

function say(line: string) {
  log.value = [line, ...log.value].slice(0, 50)
}

onMounted(() => {
  void startDevDriverHost().then(async (host) => {
    if (!host) {
      hostError.value = 'This window cannot host driver code (the in-process dev host failed to start).'
      return
    }
    const current = host.adapter
    adapter.value = current
    for (const id of host.missingDrivers)
      say(`driver record did not land: ${id}`)
    const entry = await current.ensureEntry(LIVE2D_DRIVER_ID)
    if (!entry.ok)
      say(`ensureEntry failed: ${entry.error.message}`)
    await refresh()
  })
})

async function refresh() {
  const current = adapter.value
  if (!current)
    return
  const pulled = await current.pullRows(LIVE2D_DRIVER_ID)
  if (!pulled.ok) {
    say(`pullRows failed: ${pulled.error.message}`)
    return
  }
  rows.value = pulled.value
  selected.value ??= pulled.value[0]
  say(`rows: ${pulled.value.length}`)
}

function onSelect(selection: { modelId: string, profileId: string }) {
  selected.value = rows.value.find(row => row.modelId === selection.modelId && row.profileId === selection.profileId)
    ?? rows.value.find(row => row.modelId === selection.modelId)
  say(`selected ${selection.modelId}/${selection.profileId}`)
}
</script>

<template>
  <div class="h-screen flex flex-col bg-neutral-950 text-neutral-100">
    <header class="flex items-center gap-3 border-b border-neutral-800 px-4 py-3">
      <h1 class="text-sm font-semibold tracking-wide">
        Live2D Driver Playground
      </h1>
      <span class="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
        dev host · in-memory driver store
      </span>
      <span class="ml-auto text-xs text-neutral-400">
        rows: {{ rows.length }} · mount: {{ readiness }}
      </span>
    </header>

    <p v-if="hostError" class="m-3 rounded bg-red-500/10 px-3 py-2 text-xs text-red-300">
      {{ hostError }}
    </p>

    <div class="grid grid-cols-1 min-h-0 flex-1 lg:grid-cols-[1fr_360px]">
      <section class="relative min-h-0 border-neutral-800 lg:border-r">
        <div class="absolute inset-0">
          <MountHost
            v-if="adapter && mountModel"
            ref="mountHost"
            :adapter="adapter"
            :driver-id="LIVE2D_DRIVER_ID"
            :surface="RendererMountSurfaceKind.PREVIEW"
            :purpose="RendererMountPurpose.PREVIEW"
            :model="mountModel"
            :visible="true"
            @state-change="readiness = $event"
          />
          <div
            v-else
            class="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center"
          >
            <div class="i-solar:gallery-send-bold-duotone text-5xl text-neutral-600" />
            <p class="text-sm text-neutral-300 font-medium">
              {{ adapter ? 'No model mounted' : 'Starting the driver host…' }}
            </p>
            <p v-if="adapter" class="mt-1 max-w-xs text-xs text-neutral-500">
              Import a Live2D zip below or pick a row from the driver's own picker.
            </p>
          </div>
        </div>
      </section>

      <aside class="min-h-0 overflow-y-auto p-4 space-y-5">
        <section v-if="adapter">
          <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
            Driver picker
          </h2>
          <DriverPickerHost
            :adapter="adapter"
            :driver-id="LIVE2D_DRIVER_ID"
            :current-model-id="selected?.modelId"
            :current-profile-id="selected?.profileId"
            @select="onSelect"
          />
        </section>

        <section v-if="adapter">
          <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
            Import model
          </h2>
          <ModelImportPanel
            :adapter="adapter"
            :driver-ids="[LIVE2D_DRIVER_ID]"
            @imported="refresh"
          />
        </section>

        <section v-if="adapter && selected">
          <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
            Driver panels
          </h2>
          <DriverPanelHost
            :adapter="adapter"
            :driver-id="LIVE2D_DRIVER_ID"
            :model-id="selected.modelId"
            :profile-id="selected.profileId"
            :mount-id="mountHost?.mountId"
            :surface="RendererMountSurfaceKind.PREVIEW"
            :host-surface="ModelDriverPanelHostSurface.SETTINGS"
            :readiness="readiness"
          />
        </section>

        <section>
          <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
            Log
          </h2>
          <pre class="max-h-48 overflow-y-auto rounded bg-neutral-900/70 p-2 text-[11px] text-neutral-400 font-mono">{{ log.join('\n') }}</pre>
        </section>
      </aside>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Live2D Driver Playground
  subtitleKey: tamagotchi.settings.devtools.title
</route>
