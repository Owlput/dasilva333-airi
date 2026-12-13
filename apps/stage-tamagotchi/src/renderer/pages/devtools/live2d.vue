<script setup lang="ts">
/**
 * Dev-only route: `/devtools/live2d`.
 *
 * The Live2D playground, on the driver machinery (redesign v24). Two legacy tabs, two answers:
 *
 * - **Gimmick Deck (DSL)** is gone: the VM (`start_mtn`, VarFloats, the intimacy sandbox) lives only in the
 *   frozen `Live2DModel`, and neither the SDK nor AIRI may gain an introspection interface for it — the
 *   capability is the driver's to port first (tracked in rosetta). The driver's own panels (appearance,
 *   parameters, motion policy, L-HACK) replace the deck as the editing console.
 * - **Ambient Motion (MAGIC)** survives and now drives the driver directly: the composable is host code
 *   (`stage-ui/features/motions`, no renderer dependency), and its `Pose` stream lands on the driver's own
 *   live parameter-override channel (`services.sharedValue`, key mirrors `model-driver-live2d/settings.ts`
 *   `modelParametersKey`; the mount applies it after the motion update, P3-D27/D28). Releasing removes the
 *   live value, so the model falls back to the committed record the parameters panel writes.
 *
 * NOTICE: the live key duplicates a driver-internal constant because the driver does not export one — a
 * follow-up should ship `previewModelParameters` on a driver subpath; until then this file is the only holder.
 */
import type { Pose } from '@proj-airi/model-driver-magic-live2d'
import type { ContractFailure, HostServices, ModelDriverAdapter, ModelImportCommitEntry, ModelSummary } from '@proj-airi/stage-renderer-sdk'

import DriverPanelHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPanelHost.vue'
import DriverPickerHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPickerHost.vue'
import ModelImportPanel from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/ModelImportPanel.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'
import { neutralPose } from '@proj-airi/model-driver-magic-live2d'
import { HostWindowKind, ModelDriverPanelHostSurface, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import { defaultLive2DMotionMagicDataset, live2dMotionMagicProfiles } from '@proj-airi/stage-ui/features/motions/live2d/profiles'
import { useLive2DMotionMagic } from '@proj-airi/stage-ui/features/motions/live2d/use-live2d-motion-magic'

import { LIVE2D_DRIVER_ID } from '../../../shared/model-driver-specifiers'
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
  log.value = [`${new Date().toLocaleTimeString()}  ${line}`, ...log.value].slice(0, 50)
}

async function start() {
  adapterError.value = undefined
  const started = await bootstrapModelDriverAdapter({ windowKind: HostWindowKind.SETTINGS })
  if (!started) {
    adapterError.value = 'No adapter in this window: this build cannot host driver code.'
    return
  }
  adapter.value = started

  const entry = await started.ensureEntry(LIVE2D_DRIVER_ID)
  if (!entry.ok) {
    adapterError.value = entry.error.message
    return
  }
  // NOTICE: read after `ensureEntry` resolves and keep it in a shallow ref — the services map is not reactive.
  services.value = started.servicesFor(LIVE2D_DRIVER_ID)
  say('Adapter started; the Live2D provider entry runs in this window.')
  await refresh()
}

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
  say(`Rows: ${pulled.value.length}${pulled.value.length ? ` — ${pulled.value.map(r => r.name).join(', ')}` : ''}.`)
}

function onSelect(selection: { modelId: string, profileId: string }) {
  selected.value = rows.value.find(row =>
    row.modelId === selection.modelId && row.profileId === selection.profileId)
    ?? rows.value.find(row => row.modelId === selection.modelId)
  say(`Selected ${selection.modelId} / ${selection.profileId}.`)
}

async function onImported(entries: ModelImportCommitEntry[]) {
  const imported = entries.flatMap(entry => (entry.result.ok ? [entry.result.value.name] : []))
  say(`Imported ${imported.length} model(s)${imported.length ? `: ${imported.join(', ')}` : '.'}`)
  await refresh()
}

function onStateChange(state: RendererMountReadinessState) {
  readiness.value = state
}

function onLoadFailed(message: string) {
  say(`Load failed: ${message}`)
}

function onMountError(failure: ContractFailure) {
  say(`Mount error: ${failure.code} — ${failure.message}`)
}

// --- Ambient Motion (MAGIC AR-HMM / VAR) → driver live parameters ---

const ambientMotionEnabled = ref(false)
const selectedProfileId = ref<'idle-calm' | 'speaking-excited'>('idle-calm')
const motionMethod = ref<'ar-hmm' | 'var'>('ar-hmm')

const profileOptions = [
  { value: 'idle-calm', label: 'Calm Resting' },
  { value: 'speaking-excited', label: 'Lively / Speaking' },
]

const methodOptions = [
  { value: 'ar-hmm', label: 'AR-HMM (Markov)' },
  { value: 'var', label: 'VAR (Linear)' },
]

const dynamics = ref({ follow: 1, inertia: 0.6 })
const lastPublishedPose = ref<Pose>({ ...neutralPose })

const currentDataset = computed(() => {
  return live2dMotionMagicProfiles[selectedProfileId.value]?.dataset ?? defaultLive2DMotionMagicDataset
})

/**
 * The sink, on the machinery: a Cubism parameter-override map, published to the driver's live channel at the
 * generator's rate. The scale factors are the standard Live2D angle ranges (head ±30°, body ±10°); the eyes and
 * mouth are already normalized; `eyeSquint` inverts into the open-ness parameters.
 */
const AMBIENT_PARAMETERS_KEY = (modelId: string) => `settings.model.${modelId}.parameters`

function publishAmbientPose(pose: Pose) {
  const current = services.value
  const model = selected.value
  if (!current || !model)
    return
  current.sharedValue.set(AMBIENT_PARAMETERS_KEY(model.modelId), {
    ParamAngleX: pose.headX * 30,
    ParamAngleY: pose.headY * 30,
    ParamAngleZ: pose.headZ * 30,
    ParamBodyAngleX: pose.bodyX * 10,
    ParamEyeBallX: pose.eyeX,
    ParamEyeBallY: pose.eyeY,
    ParamEyeLOpen: 1 - pose.eyeSquint,
    ParamEyeROpen: 1 - pose.eyeSquint,
    ParamMouthForm: pose.mouthForm,
    ParamMouthOpenY: pose.mouthOpen,
    ParamPositionX: pose.offsetX,
    ParamPositionY: pose.offsetY,
  })
}

function releaseAmbientPose() {
  const current = services.value
  const model = selected.value
  if (!current || !model)
    return
  // Remove, not zero: the mount falls back to the committed record, exactly as before the bench started.
  current.sharedValue.remove(AMBIENT_PARAMETERS_KEY(model.modelId))
}

const motion = useLive2DMotionMagic({
  dataset: currentDataset,
  publishPose: (pose: Pose) => {
    lastPublishedPose.value = pose
    if (ambientMotionEnabled.value)
      publishAmbientPose(pose)
  },
  releasePose: () => {
    releaseAmbientPose()
  },
})

watch(motionMethod, (newMethod) => {
  motion.method.value = newMethod
})

async function toggleAmbientMotion() {
  if (ambientMotionEnabled.value) {
    ambientMotionEnabled.value = false
    motion.stop()
    releaseAmbientPose()
  }
  else {
    ambientMotionEnabled.value = true
    if (!motion.model.value)
      await motion.initialize(currentDataset.value)
    motion.start()
  }
}

async function handleFit() {
  await motion.initialize(currentDataset.value)
  if (ambientMotionEnabled.value)
    motion.start()
}

function handleNewSeed() {
  motion.randomizeSeed()
}

watch(selectedProfileId, async () => {
  if (ambientMotionEnabled.value) {
    await motion.initialize(currentDataset.value)
    motion.start()
  }
})

watch(motionMethod, async () => {
  if (ambientMotionEnabled.value) {
    await motion.initialize(currentDataset.value)
    motion.start()
  }
})

// NOTICE: the legacy breath channel (`useLive2DMotionControl.setBreath`) has no driver twin — driver blink is
// its own timer (`live2d/blink.ts`) and the render panel owns it; the ambient bench no longer borrows breath.

onMounted(() => {
  if (isDev)
    void start()
})

onBeforeUnmount(() => {
  motion.stop()
  releaseAmbientPose()
  adapter.value?.dispose()
})
</script>

<template>
  <div class="h-screen flex flex-col bg-neutral-950 text-neutral-100">
    <template v-if="!isDev">
      <p class="p-4 text-sm font-mono">
        The Live2D playground is a development tool.
      </p>
    </template>

    <template v-else>
      <header class="flex items-center gap-3 border-b border-neutral-800 px-4 py-3">
        <h1 class="text-sm font-semibold tracking-wide">
          Live2D Driver Playground
        </h1>
        <span class="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
          driver machinery · MountHost + live parameter channel
        </span>
        <span class="ml-auto text-xs text-neutral-400">
          rows: {{ rows.length }} · mount: {{ readiness ?? 'unmounted' }}
        </span>
      </header>

      <p v-if="adapterError" class="m-3 rounded bg-red-500/10 px-3 py-2 text-xs text-red-300">
        {{ adapterError }}
      </p>

      <div class="grid grid-cols-1 min-h-0 flex-1 lg:grid-cols-[1fr_380px]">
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
              @state-change="onStateChange"
              @load-failed="onLoadFailed"
              @error="onMountError"
            />
            <div
              v-else
              class="absolute inset-0 flex flex-col items-center justify-center gap-4 text-center"
            >
              <div class="i-solar:gallery-send-bold-duotone text-5xl text-neutral-600" />
              <div>
                <p class="text-sm text-neutral-300 font-medium">
                  No model mounted
                </p>
                <p class="mt-1 text-xs text-neutral-500">
                  Pick a row from the driver's picker, or import a model3.zip — the DSL deck it used to feed is
                  a driver follow-up (the VM was never ported).
                </p>
              </div>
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
              @imported="onImported"
            />
          </section>

          <section>
            <h2 class="mb-2 text-xs text-neutral-200 font-semibold tracking-wide uppercase">
              Ambient Motion (MAGIC)
            </h2>
            <p class="mb-2 text-[11px] text-neutral-500">
              Publishes to the driver's live parameter overrides; stop restores the committed record.
            </p>
            <div class="flex items-center justify-between border border-neutral-800 rounded-xl bg-neutral-900/70 p-3">
              <p class="text-[11px] text-neutral-400">
                {{ motion.status.value }}
              </p>
              <button
                :class="[
                  'px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border',
                  ambientMotionEnabled
                    ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                    : 'bg-neutral-800 text-neutral-400 border-neutral-700 hover:bg-neutral-700',
                ]"
                :disabled="!selected"
                @click="toggleAmbientMotion"
              >
                {{ ambientMotionEnabled ? 'Active' : 'Disabled' }}
              </button>
            </div>

            <div class="mt-3 grid grid-cols-2 gap-2">
              <button
                v-for="profile in profileOptions"
                :key="profile.value"
                :class="[
                  'px-2.5 py-1.5 rounded-lg border text-xs font-medium text-center transition-colors',
                  selectedProfileId === profile.value
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-neutral-800 bg-neutral-900 text-neutral-400 hover:border-neutral-700',
                ]"
                @click="selectedProfileId = (profile.value as any)"
              >
                {{ profile.label }}
              </button>
            </div>
            <div class="mt-2 grid grid-cols-2 gap-2">
              <button
                v-for="method in methodOptions"
                :key="method.value"
                :class="[
                  'px-2.5 py-1.5 rounded-lg border text-xs font-medium text-center transition-colors',
                  motionMethod === method.value
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-neutral-800 bg-neutral-900 text-neutral-400 hover:border-neutral-700',
                ]"
                @click="motionMethod = (method.value as any)"
              >
                {{ method.label }}
              </button>
            </div>

            <div class="mt-2 flex items-center gap-2">
              <button
                class="flex flex-1 items-center justify-center gap-1.5 border border-neutral-700 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40"
                :disabled="motion.status.value === 'initializing'"
                @click="handleFit"
              >
                {{ motion.model.value ? 'Re-fit Model' : 'Fit Model' }}
              </button>
              <button
                class="flex items-center justify-center gap-1.5 border border-neutral-700 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs text-neutral-200 hover:bg-neutral-800"
                @click="handleNewSeed"
              >
                New Seed
              </button>
            </div>

            <div class="mt-3 space-y-2 border border-neutral-800 rounded-xl bg-neutral-900/50 p-3">
              <div class="flex justify-between text-xs">
                <span class="text-neutral-400">Spring Follow</span>
                <span class="text-cyan-300 font-mono">{{ dynamics.follow.toFixed(2) }}</span>
              </div>
              <input v-model.number="dynamics.follow" type="range" min="0.1" max="2.0" step="0.05" class="w-full accent-cyan-500">
              <div class="flex justify-between text-xs">
                <span class="text-neutral-400">Momentum</span>
                <span class="text-cyan-300 font-mono">{{ dynamics.inertia.toFixed(2) }}</span>
              </div>
              <input v-model.number="dynamics.inertia" type="range" min="0" max="0.95" step="0.05" class="w-full accent-cyan-500">
            </div>

            <div class="mt-3 overflow-hidden border border-neutral-800 rounded-lg bg-neutral-900/60">
              <table class="w-full text-xs">
                <tbody>
                  <tr class="border-b border-neutral-800/80">
                    <td class="px-2.5 py-1 text-neutral-400">
                      Head (°)
                    </td>
                    <td class="px-2.5 py-1 text-right text-neutral-200 font-mono">
                      {{ (lastPublishedPose.headX * 30).toFixed(1) }} / {{ (lastPublishedPose.headY * 30).toFixed(1) }} / {{ (lastPublishedPose.headZ * 30).toFixed(1) }}
                    </td>
                  </tr>
                  <tr class="border-b border-neutral-800/80">
                    <td class="px-2.5 py-1 text-neutral-400">
                      Body (°)
                    </td>
                    <td class="px-2.5 py-1 text-right text-neutral-200 font-mono">
                      {{ (lastPublishedPose.bodyX * 10).toFixed(1) }} / {{ (lastPublishedPose.bodyZ * 10).toFixed(1) }}
                    </td>
                  </tr>
                  <tr>
                    <td class="px-2.5 py-1 text-neutral-400">
                      Generated
                    </td>
                    <td class="px-2.5 py-1 text-right text-neutral-200 font-mono">
                      {{ motion.generatedDurationSeconds.value.toFixed(1) }}s ({{ motion.generatedFrameCount.value }} frames)
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-if="motion.error.value" class="mt-2 rounded bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {{ motion.error.value }}
            </p>
          </section>

          <section v-if="adapter && selected">
            <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
              Driver panels (replaces the gimmick deck)
            </h2>
            <DriverPanelHost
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

          <section>
            <h2 class="mb-2 text-xs text-neutral-400 font-semibold tracking-wide uppercase">
              Log
            </h2>
            <pre class="max-h-48 overflow-y-auto rounded bg-neutral-900/70 p-2 text-[11px] text-neutral-400 font-mono">{{ log.join('\n') }}</pre>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  title: Live2D Driver Playground
  subtitleKey: tamagotchi.settings.devtools.title
</route>
