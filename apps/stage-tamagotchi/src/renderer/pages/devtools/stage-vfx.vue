<script setup lang="ts">
/**
 * Dev-only route: `/devtools/stage-vfx`.
 *
 * Rewired (redesign v24) from the three.js aura sandbox to the **driver cue harness** for `model-driver-vrm`:
 * a mounted VRM, and a console that sends every cue kind the driver declares (`ACT`, `EXPRESSION`, `MOTION`,
 * `GAZE`, `CAPTION`, `RESET`, `PROFILE`, `CAPTURE`) and logs acceptance + settlement. The ACT path is the same
 * token grammar the control strip uses (full `<|ACT:emotion="…",intensity="…",duration="…"|>` travels verbatim;
 * the driver projects it, P3-D19).
 *
 * NOTICE: the page's namesake — the procedural VFX engine (`AuraController`, bone sockets, ground burn, GLSL
 * from `stage-ui/libs/vfx`, which is a `stage-ui-three/vfx` re-export) — has no driver surface at all: the
 * contract's `EFFECT` cue is not declared by any driver and neither AIRI nor the SDK may gain the interface.
 * The aura engine is the driver's to port (tracked in rosetta); until then this route benches cues, not VFX.
 */
import type { ContractFailure, HostServices, ModelDriverAdapter, ModelImportCommitEntry, ModelSummary } from '@proj-airi/stage-renderer-sdk'

import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import DriverPickerHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPickerHost.vue'
import ModelImportPanel from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/ModelImportPanel.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { CueKind, CueSource, GazeMode, HostWindowKind, ModelDriverPanelHostSurface, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind, ResetScope } from '@proj-airi/stage-renderer-sdk'
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'

import { VRM_DRIVER_ID } from '../../../shared/model-driver-specifiers'
import { bootstrapModelDriverAdapter } from '../../libs/model-drivers'

const isDev = import.meta.env.DEV

const adapter = shallowRef<ModelDriverAdapter>()
const adapterError = ref<string>()
const rows = ref<ModelSummary[]>([])
const selected = ref<ModelSummary>()
const readiness = ref<RendererMountReadinessState>()
const mountHost = ref<{ mountId?: string }>()
const services = shallowRef<HostServices>()
const log = ref<string[]>([])

const mountModel = computed(() => selected.value
  ? { modelId: selected.value.modelId, profileId: selected.value.profileId }
  : null)

function say(line: string) {
  log.value = [`${new Date().toLocaleTimeString()}  ${line}`, ...log.value].slice(0, 60)
}

async function start() {
  adapterError.value = undefined
  const started = await bootstrapModelDriverAdapter({ windowKind: HostWindowKind.SETTINGS })
  if (!started) {
    adapterError.value = 'No adapter in this window: this build cannot host driver code.'
    return
  }
  adapter.value = started
  const entry = await started.ensureEntry(VRM_DRIVER_ID)
  if (!entry.ok) {
    adapterError.value = entry.error.message
    return
  }
  services.value = started.servicesFor(VRM_DRIVER_ID)
  await refresh()
}

async function refresh() {
  const current = adapter.value
  if (!current)
    return
  const pulled = await current.pullRows(VRM_DRIVER_ID)
  if (!pulled.ok) {
    say(`pullRows failed: ${pulled.error.message}`)
    return
  }
  rows.value = pulled.value
  selected.value ??= pulled.value[0]
}

function onSelect(selection: { modelId: string, profileId: string }) {
  selected.value = rows.value.find(row =>
    row.modelId === selection.modelId && row.profileId === selection.profileId)
  ?? rows.value.find(row => row.modelId === selection.modelId)
}

async function onImported(entries: ModelImportCommitEntry[]) {
  say(`Imported ${entries.filter(e => e.result.ok).length} model(s).`)
  await refresh()
}

function onStateChange(state: RendererMountReadinessState) {
  readiness.value = state
}

function onMountError(failure: ContractFailure) {
  say(`Mount error: ${failure.code} — ${failure.message}`)
}

// --- Cue console ---

const actToken = ref('<|ACT:emotion="angry"|>')
const expressionKey = ref('happy')
const expressionValue = ref(1)
const motionKey = ref('idle')
const gazeX = ref(160)
const gazeY = ref(140)
const captionText = ref('stage-vfx bench caption')
const resetScope = ref<`${ResetScope}`>(ResetScope.ALL)

const QUICK_ACTS = [
  'angry',
  'excited',
  'loving',
  'peaceful',
  'flustered',
  'focused',
]

// Every `ResetScope`, for the reset dropdown — a scope the driver cannot honor shows up as a logged refusal,
// which is exactly what the harness is for.
const RESET_SCOPES: `${ResetScope}`[] = Object.values(ResetScope)

function target() {
  return {
    modelDriverId: VRM_DRIVER_ID,
    surface: RendererMountSurfaceKind.PREVIEW,
    purpose: RendererMountPurpose.PREVIEW,
  }
}

/**
 * One send, both answers: acceptance (the broker's yes/no) and settlement (what the driver did). A settled
 * `NO_TARGET` is a successful settle with nothing addressed — worth logging distinctly from a failure.
 */
async function sendCue(label: string, cue: Record<string, unknown>) {
  const current = adapter.value
  if (!current)
    return
  const sent = await current.cues.send({
    cues: [cue as unknown],
    source: CueSource.USER,
    override: true,
    target: target(),
  }, { timeoutMs: 8_000 })
  if (!sent.ok) {
    say(`${label}: refused ${sent.error.code} — ${sent.error.message}`)
    return
  }
  say(`${label}: accepted (nonce ${sent.value.nonce})`)
  const settled = await sent.value.settled
  if (!settled.ok) {
    say(`${label}: settle failed ${settled.error.code} — ${settled.error.message}`)
    return
  }
  for (const result of settled.value.results) {
    if (result.status === 'resolved') {
      const value = result.value as { kind: string, mime?: string, width?: number, height?: number, data?: ArrayBuffer }
      const capture = value.kind === CueKind.CAPTURE
        ? ` — ${value.mime} ${value.width}x${value.height}, ${value.data?.byteLength ?? 0} bytes`
        : ''
      say(`${label}: resolved on mount (${value.kind})${capture}`)
    }
    else {
      say(`${label}: ${result.status} — ${'reason' in result
        ? result.reason
        : 'no detail'}`)
    }
  }
}

function sendAct(token: string) {
  void sendCue(`ACT ${token}`, { kind: CueKind.ACT, actToken: token })
}

function sendExpression() {
  void sendCue(`EXPRESSION ${expressionKey.value}`, { kind: CueKind.EXPRESSION, key: expressionKey.value, value: expressionValue.value })
}

function sendMotion() {
  void sendCue(`MOTION ${motionKey.value}`, { kind: CueKind.MOTION, key: motionKey.value })
}

function sendGaze() {
  void sendCue(`GAZE ${gazeX.value},${gazeY.value}`, {
    kind: CueKind.GAZE,
    mode: GazeMode.TARGET,
    point: { x: gazeX.value, y: gazeY.value },
  })
}

function sendCaption() {
  void sendCue('CAPTION', { kind: CueKind.CAPTION, text: captionText.value, utteranceId: `devtools-${Date.now()}` })
}

function sendProfile() {
  const profileId = selected.value?.profileId
  if (!profileId) {
    say('PROFILE: the selected row carries no profile to switch to')
    return
  }
  void sendCue(`PROFILE ${profileId}`, { kind: CueKind.PROFILE, profileId })
}

function sendCapture() {
  void sendCue('CAPTURE', { kind: CueKind.CAPTURE })
}

function sendReset() {
  void sendCue(`RESET ${resetScope.value}`, { kind: CueKind.RESET, scope: resetScope.value })
}

onMounted(() => {
  if (isDev)
    void start()
})

onUnmounted(() => {
  adapter.value?.dispose()
})
</script>

<template>
  <div class="h-screen flex flex-col bg-neutral-950 text-neutral-100 font-sans">
    <template v-if="!isDev">
      <p class="p-4 text-sm font-mono">
        The stage cue harness is a development tool.
      </p>
    </template>

    <template v-else>
      <header class="flex items-center gap-3 border-b border-neutral-800/80 bg-neutral-900/50 px-4 py-2.5 backdrop-blur-md">
        <div class="flex items-center gap-2">
          <div class="i-solar:double-alt-arrow-right-bold-duotone size-5 text-amber-400" />
          <h1 class="text-sm text-neutral-100 font-bold tracking-wide">
            Stage Cue Harness (driver VRM)
          </h1>
        </div>
        <span class="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300 font-mono">
          procedural auras = driver follow-up (no EFFECT surface)
        </span>
        <span class="ml-auto text-xs text-neutral-400">
          rows: {{ rows.length }} · mount: {{ readiness ?? 'unmounted' }}
        </span>
      </header>

      <p v-if="adapterError" class="m-3 rounded bg-red-500/10 px-3 py-2 text-xs text-red-300">
        {{ adapterError }}
      </p>

      <div class="grid grid-cols-1 min-h-0 flex-1 lg:grid-cols-[1fr_400px]">
        <div class="relative h-full w-full overflow-hidden">
          <MountHost
            v-if="adapter && mountModel"
            ref="mountHost"
            :adapter="adapter"
            :driver-id="VRM_DRIVER_ID"
            :surface="RendererMountSurfaceKind.PREVIEW"
            :purpose="RendererMountPurpose.PREVIEW"
            :model="mountModel"
            :visible="true"
            @state-change="onStateChange"
            @error="onMountError"
          />
          <div v-else class="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-neutral-500 font-mono">
            {{ adapter ? 'Pick or import a VRM row to mount it.' : 'Starting the driver host…' }}
          </div>
        </div>

        <aside class="flex flex-col gap-4 overflow-y-auto border-l border-neutral-800/80 bg-neutral-900/60 p-4 backdrop-blur-lg">
          <section v-if="adapter">
            <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
              Picker / Import
            </h2>
            <DriverPickerHost
              :adapter="adapter"
              :driver-id="VRM_DRIVER_ID"
              :current-model-id="selected?.modelId"
              :current-profile-id="selected?.profileId"
              @select="onSelect"
            />
            <ModelImportPanel
              class="mt-2"
              :adapter="adapter"
              :driver-ids="[VRM_DRIVER_ID]"
              @imported="onImported"
            />
          </section>

          <section class="flex flex-col gap-2 border border-neutral-800 rounded-xl bg-neutral-950/50 p-3.5">
            <h2 class="text-xs text-neutral-300 font-bold tracking-wider uppercase">
              ACT tokens (verbatim)
            </h2>
            <div class="flex gap-1.5">
              <input
                v-model="actToken"
                class="flex-1 border border-neutral-700 rounded bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-100 font-mono focus:border-primary-500 focus:outline-none"
              >
              <button class="rounded bg-primary-600 px-3 py-1.5 text-xs text-white font-semibold hover:bg-primary-500" @click="sendAct(actToken)">
                Send
              </button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="emotion in QUICK_ACTS"
                :key="emotion"
                class="border border-neutral-700 rounded bg-neutral-900 px-2 py-0.5 text-[11px] text-neutral-300 hover:bg-neutral-800"
                @click="sendAct(`<|ACT:emotion=&quot;${emotion}&quot;|>`)"
              >
                {{ emotion }}
              </button>
            </div>
          </section>

          <section class="flex flex-col gap-2 border border-neutral-800 rounded-xl bg-neutral-950/50 p-3.5 text-xs">
            <h2 class="text-neutral-300 font-bold tracking-wider uppercase">
              Declared cue kinds
            </h2>
            <div class="flex items-center gap-2">
              <input v-model="expressionKey" class="w-28 border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
              <input v-model.number="expressionValue" type="number" min="0" max="1" step="0.1" class="w-16 border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" @click="sendExpression">
                EXPRESSION
              </button>
            </div>
            <div class="flex items-center gap-2">
              <input v-model="motionKey" placeholder="motion key" class="w-28 border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" @click="sendMotion">
                MOTION
              </button>
            </div>
            <div class="flex items-center gap-2">
              <input v-model.number="gazeX" type="number" min="0" step="10" class="w-16 border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
              <input v-model.number="gazeY" type="number" min="0" step="10" class="w-16 border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
              <span class="text-[10px] text-neutral-500">px</span>
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" @click="sendGaze">
                GAZE
              </button>
            </div>
            <div class="flex items-center gap-2">
              <input v-model="captionText" class="flex-1 border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" @click="sendCaption">
                CAPTION
              </button>
            </div>
            <div class="flex items-center gap-2">
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" :disabled="!selected?.profileId" @click="sendProfile">
                PROFILE {{ selected?.profileId ?? '—' }}
              </button>
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" @click="sendCapture">
                CAPTURE
              </button>
            </div>
            <div class="flex items-center gap-2">
              <select v-model="resetScope" class="border border-neutral-700 rounded bg-neutral-900 px-2 py-1 font-mono">
                <option v-for="scope in RESET_SCOPES" :key="scope" :value="scope">
                  {{ scope }}
                </option>
              </select>
              <button class="rounded bg-neutral-800 px-2 py-1 hover:bg-neutral-700" @click="sendReset">
                RESET
              </button>
            </div>
          </section>

          <section v-if="adapter && selected">
            <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
              Driver panels
            </h2>
            <DriverPanelHost
              :adapter="adapter"
              :driver-id="VRM_DRIVER_ID"
              :model-id="selected.modelId"
              :profile-id="selected.profileId"
              :mount-id="mountHost?.mountId"
              :surface="RendererMountSurfaceKind.PREVIEW"
              :host-surface="ModelDriverPanelHostSurface.SETTINGS"
              :readiness="readiness ?? RendererMountReadinessState.UNMOUNTED"
            />
          </section>

          <section>
            <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
              Log
            </h2>
            <pre class="max-h-56 overflow-y-auto rounded bg-neutral-900/70 p-2 text-[11px] text-neutral-400 font-mono">{{ log.join('\n') }}</pre>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Stage Cue Harness
  subtitleKey: tamagotchi.settings.devtools.title
</route>
