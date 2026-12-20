<script setup lang="ts">
import type { PerceptionState, VrmPoseTargets } from '@proj-airi/model-driver-mediapipe'
import type { LiveMediaStreamCapture } from '@proj-airi/multimodal-sdk'
import type { Vector3Like } from 'three'

/**
 * Dev-only route: `/devtools/model-driver-mediapipe`.
 *
 * The MediaPipe mocap bench. The legacy VRM viewer it drove through `ThreeScene.setVrmFrameHook` is detached
 * (redesign v24), and the driver side cannot take the feed yet: `model-driver-mediapipe` is not an RFC driver
 * (no manifest/manager/provider), and no driver exposes a continuous pose-input interface — that capability is
 * the driver's to build (tracked in rosetta), so the viewer panel shows the pose targets the applier *would*
 * write instead. The engine half of this bench (detection, overlay, telemetry) is entirely host code and stays.
 */
import { createMediaPipeBackend, createMocapEngine, drawOverlay, poseToVrmTargets } from '@proj-airi/model-driver-mediapipe'
import { getBrowserCaptureRuntime, openLiveMediaStream } from '@proj-airi/multimodal-sdk'
import { Checkbox } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'

const status = ref<'idle' | 'starting' | 'running' | 'error'>('idle')
const errorMessage = ref('')
const pipelineEnabled = ref(true)
const syncingToggleState = ref(false)
const ignoreErrorsUntil = ref(0)

const videoRef = ref<HTMLVideoElement>()
const canvasRef = ref<HTMLCanvasElement>()
let stream: MediaStream | undefined
let capture: LiveMediaStreamCapture | undefined
let engine: ReturnType<typeof createMocapEngine> | undefined

// config on the page
const config = ref({
  enabled: {
    pose: true,
    hands: true,
    face: true,
  },
  hz: {
    pose: 30,
    hands: 30,
    face: 30,
  },
  maxPeople: 1 as const, // Fixed to 1 for simplicity
})

const vrmMapping = ref({
  flipX: true,
  flipY: true,
  flipZ: false,
})

const poseFiltering = ref({
  minVisibility: 0.5,
})

// MediaPipe assets config
const latestState = ref<PerceptionState>()
const latestPoseTargets = ref<VrmPoseTargets>()
const prevPoseTargets = ref<VrmPoseTargets>()
const prevPoseForward = ref<Vector3Like>()

/** The bones the applier would write, rendered as telemetry: what a future pose-capable driver would receive. */
const poseTargetRows = computed(() => Object.entries(latestPoseTargets.value ?? {}).map(([bone, target]) => ({
  bone,
  text: (['rotation', 'pole', 'position'] as const)
    .map((field) => {
      const v = (target as unknown as Record<string, Vector3Like | undefined>)[field]
      return v
        ? `${field} ${v.x.toFixed(2)},${v.y.toFixed(2)},${v.z.toFixed(2)}`
        : ''
    })
    .filter(Boolean)
    .join(' · '),
})))

// Snapshot summary of the running state
const summary = computed(() => {
  const enabled = Object.entries(config.value.enabled)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(', ') || 'none'

  const fps = latestState.value?.quality.fps
  const latency = latestState.value?.quality.latencyMs
  const dropped = latestState.value?.quality.droppedFrames

  return [
    `enabled: ${enabled}`,
    `hz: pose ${config.value.hz.pose}, hands ${config.value.hz.hands}, face ${config.value.hz.face}`,
    fps != null
      ? `fps ${fps.toFixed(1)}`
      : null,
    latency != null
      ? `latency ${latency.toFixed(1)}ms`
      : null,
    dropped != null
      ? `dropped ${dropped}`
      : null,
  ].filter(Boolean).join(' | ')
})

const poseVisibilityDebug = computed(() => {
  const pose = latestState.value?.pose
  const lm = pose?.landmarks2d
  const world = pose?.worldLandmarks
  if (!lm?.length)
    return 'pose: (no landmarks)'

  const pick = (i: number) => {
    const v = lm[i]?.visibility
    return v == null || !Number.isFinite(v)
      ? 'na'
      : v.toFixed(2)
  }

  const withVis = lm.filter(p => p.visibility != null && Number.isFinite(p.visibility)).length
  const worldWithVis = world?.filter(p => p.visibility != null && Number.isFinite(p.visibility)).length ?? 0
  return [
    `pose 2d vis ${withVis}/${lm.length}`,
    `pose 3d vis ${worldWithVis}/${world?.length ?? 0}`,
    `LS ${pick(11)} RS ${pick(12)} LE ${pick(13)} RE ${pick(14)}`,
    `LW ${pick(15)} RW ${pick(16)} LH ${pick(23)} RH ${pick(24)}`,
  ].join(' | ')
})

// Start camera and pipeline
async function startCamera() {
  if (status.value === 'starting' || status.value === 'running')
    return

  status.value = 'starting'
  errorMessage.value = ''

  try {
    stop()
    capture = await openLiveMediaStream(getBrowserCaptureRuntime().cameraSource())
    stream = capture.stream
    if (!videoRef.value)
      throw new Error('video element not mounted')

    videoRef.value.srcObject = stream
    await videoRef.value.play()

    status.value = 'running'
    await startPipeline()
  }
  catch (err) {
    status.value = 'error'
    errorMessage.value = err instanceof Error
      ? err.message
      : String(err)
    console.error('Failed to start camera or pipeline:', err)

    syncingToggleState.value = true
    pipelineEnabled.value = false
    syncingToggleState.value = false
  }
}

async function startPipeline() {
  if (!videoRef.value)
    return
  if (engine)
    return

  const backend = createMediaPipeBackend()
  engine = createMocapEngine(backend, toRaw(config.value))
  await engine.init()

  engine.start(
    {
      getFrame: () => videoRef.value as HTMLVideoElement,
    },
    (state) => {
      latestState.value = state
      const axis = {
        x: vrmMapping.value.flipX
          ? -1
          : 1,
        y: vrmMapping.value.flipY
          ? -1
          : 1,
        z: vrmMapping.value.flipZ
          ? -1
          : 1,
      } as const

      const poseTargets = (config.value.enabled.pose && state.pose?.worldLandmarks?.length)
        ? poseToVrmTargets(state.pose, {
            axis,
            confidence: { minVisibility: poseFiltering.value.minVisibility },
            stabilize: {
              previousTargets: prevPoseTargets.value,
              previousForward: prevPoseForward.value,
            },
          })
        : {}

      const hasAny = Object.keys(poseTargets).length > 0
      latestPoseTargets.value = hasAny ? poseTargets : undefined
      if (hasAny) {
        prevPoseTargets.value = poseTargets
        const derivedForward = poseTargets.hips?.pole ?? poseTargets.spine?.pole
        if (derivedForward)
          prevPoseForward.value = derivedForward
      }

      const canvas = canvasRef.value
      const video = videoRef.value
      if (!canvas || !video)
        return

      const w = video.videoWidth || 640
      const h = video.videoHeight || 480
      if (canvas.width !== w)
        canvas.width = w
      if (canvas.height !== h)
        canvas.height = h

      const ctx = canvas.getContext('2d')
      if (!ctx)
        return

      drawOverlay(ctx, state, config.value.enabled)
    },
    {
      onError: (err) => {
        if (!pipelineEnabled.value || Date.now() < ignoreErrorsUntil.value) {
          console.warn('Ignored pipeline error during stop:', err)
          return
        }

        errorMessage.value = err instanceof Error
          ? err.message
          : String(err)
        // Ensure resources are released, but keep the error status visible.
        stop()
        status.value = 'error'
        console.error('Pipeline error:', err)
      },
    },
  )
}

function stopPipeline() {
  engine?.stop()
  engine = undefined
  latestState.value = undefined
  latestPoseTargets.value = undefined
  prevPoseTargets.value = undefined
  prevPoseForward.value = undefined
}

function stop() {
  // During stop, MediaPipe may still be processing an in-flight frame; ignore transient errors.
  ignoreErrorsUntil.value = Date.now() + 1500
  canvasRef.value?.getContext('2d')?.clearRect(0, 0, canvasRef.value.width, canvasRef.value.height)
  stopPipeline()

  const currentCapture = capture
  capture = undefined
  stream = undefined
  if (currentCapture)
    void currentCapture.stop().catch(error => console.error('Failed to stop camera capture:', error))

  if (videoRef.value)
    videoRef.value.srcObject = null

  status.value = 'idle'
}

watch(config, (val) => {
  engine?.updateConfig(toRaw(val))
}, { deep: true })

watch(pipelineEnabled, async (enabled) => {
  if (syncingToggleState.value)
    return

  if (enabled)
    await startCamera()
  else
    stop()
})

onMounted(() => {
  // Autostart for convenience
  if (pipelineEnabled.value)
    startCamera()
})

onUnmounted(() => {
  stop()
})
</script>

<template>
  <div :class="['p-4', 'space-y-4']">
    <div>
      <div :class="['text-lg', 'font-600']">
        MediaPipe Workshop Playground
      </div>
    </div>

    <!-- Top config -->
    <div :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'dark:border-neutral-700/40', 'p-3', 'space-y-3']">
      <div :class="['flex', 'items-start', 'justify-between', 'gap-3', 'flex-wrap']">
        <div :class="['space-y-1']">
          <div :class="['font-600']">
            Config
          </div>
          <div :class="['text-xs', 'text-neutral-500']">
            {{ summary }}
          </div>
        </div>

        <label :class="['flex', 'items-center', 'gap-3']">
          <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
            {{ pipelineEnabled ? 'Running' : 'Stopped' }}
          </div>
          <Checkbox v-model="pipelineEnabled" />
        </label>
      </div>

      <div :class="['grid', 'gap-3', 'lg:grid-cols-3']">
        <div :class="['flex', 'items-center', 'justify-between', 'gap-3']">
          <label :class="['flex', 'items-center', 'gap-2', 'text-sm']">
            <input v-model="config.enabled.pose" type="checkbox">
            Pose
          </label>
          <label :class="['flex', 'items-center', 'gap-2']">
            <div :class="['text-xs', 'text-neutral-500']">
              Hz
            </div>
            <input
              v-model.number="config.hz.pose"
              type="number"
              min="1"
              max="60"
              :class="['w-24', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
            >
          </label>
        </div>

        <div :class="['flex', 'items-center', 'justify-between', 'gap-3']">
          <label :class="['flex', 'items-center', 'gap-2', 'text-sm']">
            <input v-model="config.enabled.hands" type="checkbox">
            Hands
          </label>
          <label :class="['flex', 'items-center', 'gap-2']">
            <div :class="['text-xs', 'text-neutral-500']">
              Hz
            </div>
            <input
              v-model.number="config.hz.hands"
              type="number"
              min="1"
              max="60"
              :class="['w-24', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
            >
          </label>
        </div>

        <div :class="['flex', 'items-center', 'justify-between', 'gap-3']">
          <label :class="['flex', 'items-center', 'gap-2', 'text-sm']">
            <input v-model="config.enabled.face" type="checkbox">
            Face
          </label>
          <label :class="['flex', 'items-center', 'gap-2']">
            <div :class="['text-xs', 'text-neutral-500']">
              Hz
            </div>
            <input
              v-model.number="config.hz.face"
              type="number"
              min="1"
              max="60"
              :class="['w-24', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
            >
          </label>
        </div>
      </div>

      <div :class="['flex', 'items-center', 'justify-between', 'gap-4', 'flex-wrap']">
        <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
          VRM Mapping
        </div>
        <div :class="['flex', 'items-center', 'gap-6', 'flex-wrap']">
          <label :class="['flex', 'items-center', 'gap-3']">
            <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
              Flip X
            </div>
            <Checkbox v-model="vrmMapping.flipX" />
          </label>
          <label :class="['flex', 'items-center', 'gap-3']">
            <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
              Flip Y
            </div>
            <Checkbox v-model="vrmMapping.flipY" />
          </label>
          <label :class="['flex', 'items-center', 'gap-3']">
            <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
              Flip Z
            </div>
            <Checkbox v-model="vrmMapping.flipZ" />
          </label>
        </div>
      </div>

      <div :class="['flex', 'items-center', 'justify-between', 'gap-4', 'flex-wrap']">
        <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
          Pose Filtering
        </div>
        <label :class="['flex', 'items-center', 'gap-3']">
          <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
            Min Visibility
          </div>
          <input
            v-model.number="poseFiltering.minVisibility"
            type="number"
            min="0"
            max="1"
            step="0.05"
            :class="['w-24', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
          >
        </label>
      </div>

      <div :class="['text-xs', 'text-neutral-500']">
        Note: `@mediapipe/tasks-vision` runs sync and may block the main thread. This workshop drops frames when busy to keep UI responsive.
      </div>
      <div :class="['text-xs', 'text-neutral-500', 'break-words']">
        {{ poseVisibilityDebug }}
      </div>
    </div>

    <!-- Main: camera + VRM -->
    <div :class="['grid', 'gap-4', 'lg:grid-cols-2']">
      <div :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'dark:border-neutral-700/40', 'overflow-hidden']">
        <div :class="['relative', 'aspect-video', 'bg-black']">
          <video
            ref="videoRef"
            muted
            playsinline
            :class="['absolute', 'inset-0', 'h-full', 'w-full', 'object-cover', 'opacity-70']"
          />
          <canvas
            ref="canvasRef"
            :class="['absolute', 'inset-0', 'h-full', 'w-full', 'object-cover', 'opacity-70']"
          />

          <div
            :class="[
              'absolute',
              'left-3',
              'top-3',
              'rounded-lg',
              'bg-black/50',
              'px-2',
              'py-1',
              'text-xs',
              'text-white',
              'backdrop-blur',
            ]"
          >
            <div>Status: {{ status }}</div>
            <div v-if="status === 'error'" :class="['text-red-300']">
              {{ errorMessage }}
            </div>
          </div>
        </div>
      </div>

      <div :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'dark:border-neutral-700/40', 'overflow-hidden']">
        <div :class="['h-full', 'min-h-80', 'overflow-y-auto', 'p-3']">
          <div :class="['mb-2', 'text-xs', 'text-neutral-500']">
            Pose targets (telemetry — the VRM viewer needs a pose-capable driver first)
          </div>
          <table v-if="poseTargetRows.length" :class="['w-full', 'text-xs', 'font-mono']">
            <tbody>
              <tr
                v-for="row in poseTargetRows"
                :key="row.bone"
                class="border-b border-neutral-200/40 last:border-0 dark:border-neutral-800"
              >
                <td :class="['py-1', 'pr-2', 'text-neutral-400']">
                  {{ row.bone }}
                </td>
                <td :class="['py-1', 'break-words', 'text-neutral-200']">
                  {{ row.text }}
                </td>
              </tr>
            </tbody>
          </table>
          <div v-else :class="['text-sm', 'text-neutral-500']">
            {{ status === 'running' ? 'No targets yet — face the camera.' : 'Pipeline stopped.' }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: plain
</route>
