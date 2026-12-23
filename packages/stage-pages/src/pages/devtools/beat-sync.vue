<script setup lang="ts">
/**
 * Dev-only route: `/devtools/beat-sync`.
 *
 * Rewired (redesign v24) off the frozen `@proj-airi/stage-ui-live2d` beat controller: the page keeps its own
 * spring solver and trail canvas (they were always page code) and drives a mounted Live2D **driver** model
 * through the driver's live parameter-override channel (`services.sharedValue`, key mirrors
 * `model-driver-live2d/settings.ts` `modelParametersKey`; same trick as the desktop ambient-motion bench).
 *
 * What is gone with the controller is driver functionality, not host functionality: beat *styles*, BPM
 * detection and the auto-shift live inside `createBeatSyncController`, the contract has no per-frame input,
 * and AIRI/SDK gained no new interface this round (redesign rule). Until the Live2D driver grows its own beat
 * layer, this bench feeds it hand-punched impulses and watches the head follow.
 *
 * Windows without an injected driver host (web, pocket) run the math sandbox only — the mount column says so.
 */
import type { ModelDriverAdapter, ModelSummary, RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'

import DriverPickerHost from '@proj-airi/stage-ui/components/scenarios/settings/model-drivers/DriverPickerHost.vue'
import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { useModelDriverHost } from '@proj-airi/stage-ui/libs/model-drivers/host'
import { Button, Callout, FieldRange, Section } from '@proj-airi/ui'
import { useRafFn } from '@vueuse/core'
import { computed, onUnmounted, reactive, ref } from 'vue'

interface TrailPoint { x: number, y: number, t: number }

const baseAngleX = ref(0)
const baseAngleY = ref(0)
const baseAngleZ = ref(0)
const scale = ref(6) // px per degree
const dampingOverlay = ref(0.08)
const timeWindowMs = 4000
const punch = ref(14) // degrees per hit

const trail = ref<TrailPoint[]>([])
const canvasXY = ref<HTMLCanvasElement>()
const nowTs = ref(performance.now())

const state = reactive({
  angleX: 0,
  angleY: 0,
  angleZ: 0,
  velX: 0,
  velY: 0,
  velZ: 0,
  last: performance.now(),
})

const formatDegrees = (value: number) => `${value.toFixed(1)}°`
const formatScale = (value: number) => `${value.toFixed(1)} px/deg`
const formatFade = (value: number) => value.toFixed(2)

function impulse() {
  const p = punch.value
  // Page-owned beat feel: a downward nod with a roll flick — the same shape the old V-sequence first beat had.
  state.velY -= p
  state.velZ += (Math.random() - 0.5) * p
}

function springTowardBase(now: number) {
  const dt = Math.min((now - state.last) / 1000, 0.1)
  if (!Number.isFinite(dt))
    return
  state.last = now

  // Semi-implicit Euler toward the base angles — the parameters panel's user pins stay under the live override,
  // which is exactly what it looked like on the legacy hook too (the hook owned the channel while it ran).
  const stiffness = 120
  const damping = 16
  for (const key of ['angleX', 'angleY', 'angleZ'] as const) {
    const base = key === 'angleX'
      ? baseAngleX.value
      : key === 'angleY'
        ? baseAngleY.value
        : baseAngleZ.value
    const velKey = key.replace('angle', 'vel') as 'velX' | 'velY' | 'velZ'
    const accel = stiffness * (base - state[key]) - damping * state[velKey]
    state[velKey] += accel * dt
    state[key] += state[velKey] * dt
  }
}

function pushSamples(now: number) {
  if (!Number.isFinite(state.angleX) || !Number.isFinite(state.angleZ))
    return
  trail.value.push({ x: state.angleY, y: state.angleZ, t: now })
  const cutoff = now - timeWindowMs
  while (trail.value.length && trail.value[0].t < cutoff)
    trail.value.shift()
}

function drawXY() {
  const canvas = canvasXY.value
  if (!canvas)
    return

  const dpr = window.devicePixelRatio || 1
  const { clientWidth, clientHeight } = canvas
  if (canvas.width !== clientWidth * dpr || canvas.height !== clientHeight * dpr) {
    canvas.width = clientWidth * dpr
    canvas.height = clientHeight * dpr
  }

  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  ctx.save()
  ctx.scale(dpr, dpr)

  ctx.fillStyle = `rgba(0, 0, 0, ${dampingOverlay.value})`
  ctx.fillRect(0, 0, clientWidth, clientHeight)

  const centerX = clientWidth / 2
  const centerY = clientHeight / 2

  ctx.strokeStyle = 'rgba(255,255,255,0.12)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(0, centerY)
  ctx.lineTo(clientWidth, centerY)
  ctx.moveTo(centerX, 0)
  ctx.lineTo(centerX, clientHeight)
  ctx.stroke()

  ctx.fillStyle = 'rgba(94,234,212,0.4)'
  ctx.strokeStyle = 'rgba(94,234,212,1)'
  ctx.lineWidth = 2
  ctx.beginPath()
  trail.value.forEach((p, idx) => {
    const x = centerX + p.x * scale.value
    const y = centerY - p.y * scale.value
    if (idx === 0)
      ctx.moveTo(x, y)
    else
      ctx.lineTo(x, y)
  })
  ctx.stroke()

  const head = trail.value[trail.value.length - 1]
  if (head) {
    ctx.beginPath()
    ctx.arc(centerX + head.x * scale.value, centerY - head.y * scale.value, 5, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.restore()
}

// --- Driver mount (only where a host is injected) ---

const host = useModelDriverHost()
const adapter = computed<ModelDriverAdapter | undefined>(() => host?.adapter.value)
const rows = ref<ModelSummary[]>([])
const selected = ref<ModelSummary>()
const readiness = ref<RendererMountReadinessState>()
const live2dDriverId = ref<string>()
let services: ReturnType<ModelDriverAdapter['servicesFor']> | undefined

const mountModel = computed(() => selected.value
  ? { modelId: selected.value.modelId, profileId: selected.value.profileId }
  : null)

/** Mirrors driver-live2d `modelParametersKey`; removal (not zero) hands the model back to its committed record. */
const parametersKey = (modelId: string) => `settings.model.${modelId}.parameters`

async function refreshRows() {
  const current = adapter.value
  if (!current)
    return
  // NOTICE: this package declares no driver dependency on purpose (pages reach the machinery only through
  // stage-ui frames and the contract), so the Live2D driver is resolved from the host's own state — the
  // manifest's `name` is a stable, locale-independent string, unlike any id this file could hardcode.
  const state = await current.hostState()
  const live2d = state.drivers.find(driver => driver.name === 'Live2D')
  if (!live2d)
    return
  live2dDriverId.value = live2d.driverId
  const entry = await current.ensureEntry(live2d.driverId)
  if (!entry.ok)
    return
  services = current.servicesFor(live2d.driverId)
  const pulled = await current.pullRows(live2d.driverId)
  if (pulled.ok) {
    rows.value = pulled.value
    selected.value ??= pulled.value[0]
  }
}

if (adapter.value)
  void refreshRows()

function onSelect(selection: { modelId: string, profileId: string }) {
  selected.value = rows.value.find(row =>
    row.modelId === selection.modelId && row.profileId === selection.profileId)
  ?? rows.value.find(row => row.modelId === selection.modelId)
}

useRafFn(({ timestamp }) => {
  nowTs.value = timestamp
  springTowardBase(timestamp)
  pushSamples(timestamp)
  drawXY()

  const model = selected.value
  if (services && model) {
    services.sharedValue.set(parametersKey(model.modelId), {
      ParamAngleX: state.angleX,
      ParamAngleY: state.angleY,
      ParamAngleZ: state.angleZ,
    })
  }
})

onUnmounted(() => {
  const model = selected.value
  if (services && model)
    services.sharedValue.remove(parametersKey(model.modelId))
})
</script>

<template>
  <div class="grid gap-4 p-4 lg:grid-cols-[2fr_1fr]">
    <Section
      title="Beat sandbox (page-owned spring)"
      icon="i-solar:cursor-linear"
      inner-class="gap-4"
    >
      <div class="flex flex-wrap items-center gap-3">
        <Button label="Hit beat" icon="i-solar:flash-bold-duotone" size="sm" @click="impulse" />
      </div>

      <div class="grid gap-4 md:grid-cols-2">
        <FieldRange
          v-model="baseAngleX"
          label="Base X"
          description="Baseline tilt forward/back"
          :min="-20"
          :max="20"
          :step="0.1"
          :format-value="formatDegrees"
        />
        <FieldRange
          v-model="baseAngleY"
          label="Base Y"
          description="Baseline tilt left/right"
          :min="-20"
          :max="20"
          :step="0.1"
          :format-value="formatDegrees"
        />
        <FieldRange
          v-model="baseAngleZ"
          label="Base Z"
          description="Baseline roll"
          :min="-20"
          :max="20"
          :step="0.1"
          :format-value="formatDegrees"
        />
        <FieldRange
          v-model="punch"
          label="Punch"
          description="Impulse strength per hit"
          :min="2"
          :max="40"
          :step="1"
          :format-value="formatDegrees"
        />
        <FieldRange
          v-model="scale"
          label="Scale (px/deg)"
          description="Trail & marker scale"
          :min="2"
          :max="18"
          :step="0.5"
          :format-value="formatScale"
        />
        <FieldRange
          v-model="dampingOverlay"
          label="Trail fade"
          description="Overlay alpha for XY trace"
          :min="0.02"
          :max="0.3"
          :step="0.01"
          :format-value="formatFade"
        />
      </div>

      <div class="h-80 w-full overflow-hidden border border-neutral-200/70 rounded-xl bg-neutral-900/80 dark:border-neutral-800/60">
        <canvas ref="canvasXY" class="h-full w-full" />
      </div>
    </Section>

    <Section
      title="Driver mount"
      icon="i-solar:gallery-send-bold-duotone"
      inner-class="gap-4"
    >
      <template v-if="adapter && live2dDriverId">
        <DriverPickerHost
          :adapter="adapter"
          :driver-id="live2dDriverId"
          :current-model-id="selected?.modelId"
          :current-profile-id="selected?.profileId"
          @select="onSelect"
        />
        <div class="h-96 overflow-hidden border border-neutral-200/70 rounded-xl dark:border-neutral-800/60">
          <MountHost
            v-if="mountModel"
            :adapter="adapter"
            :driver-id="live2dDriverId"
            :surface="RendererMountSurfaceKind.PREVIEW"
            :purpose="RendererMountPurpose.PREVIEW"
            :model="mountModel"
            :visible="true"
            @state-change="readiness = $event"
          />
          <p v-else class="p-3 text-xs text-neutral-500">
            Pick a Live2D row to mount; the spring publishes to its live parameter overrides while it runs.
          </p>
        </div>
        <div class="text-xs text-neutral-500 font-mono">
          rows: {{ rows.length }} · mount: {{ readiness ?? 'unmounted' }} · angles:
          {{ state.angleX.toFixed(1) }} / {{ state.angleY.toFixed(1) }} / {{ state.angleZ.toFixed(1) }}
        </div>
      </template>
      <Callout v-else label="No driver host in this window" theme="orange">
        <div class="text-xs text-neutral-700 dark:text-neutral-200">
          Web and Pocket boot without `provideModelDriverHost`, so this column is math-only there. The beat
          controller's styles/BPM detection were legacy-renderer code; a beat layer is a driver-live2d
          follow-up (see rosetta, redesign v24).
        </div>
      </Callout>
    </Section>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
  titleKey: settings.pages.modules.beat_sync.title
  subtitleKey: tamagotchi.settings.devtools.title
</route>
