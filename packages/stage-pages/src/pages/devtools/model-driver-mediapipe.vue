<script setup lang="ts">
import type { InferenceApi } from '@proj-airi/inference-sdk/inference-api'
import type {
  ProviderListing,
  SourceBackedInferenceRun,
} from '@proj-airi/inference-sdk/inference-source-runs'
import type { PoseFrame } from '@proj-airi/inference-sdk/provider-contract'
import type { VrmPoseTargets } from '@proj-airi/mediapipe-perception'
import type {
  AvailableSource,
  MediaGraphCatalog,
  MediaGraphConfiguration,
  MediaGraphConfigurationResult,
  MultimodalSdkApi,
} from '@proj-airi/multimodal-sdk'
import type { Vector3Like } from 'three'

import { errorMessageFrom } from '@moeru/std'
/**
 * Dev-only route: `/devtools/model-driver-mediapipe`.
 *
 * Preview/control and capture/inference host are separate surfaces. The host
 * loads the MediaPipe provider and owns the camera source. The preview builds
 * a remote multimodal graph from its catalog, then consumes the provider result
 * through the local inference SDK. No video frame is sent to the preview.
 */
import { INFERENCE_SDK_IDENTITY } from '@proj-airi/inference-sdk/inference-api'
import { drawOverlay, poseToVrmTargets } from '@proj-airi/mediapipe-perception'
import {
  MULTIMODAL_SDK_IDENTITY,
  VIDEO_SAMPLER_NODE_TYPE,
  VIRTUAL_VIDEO_SINK_ID,
} from '@proj-airi/multimodal-sdk'
import { ensureMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk/plugin-host'
import { getActivePlatformInstance } from '@proj-airi/platform'
import { Checkbox } from '@proj-airi/ui'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

import {
  connectRemoteMultimodalGraph,
  filterRemoteHostsWithProviders,
  listRemoteMultimodalInstances,
} from '../../composables/remote-multimodal'

type Surface = 'preview' | 'host'
type Placement = 'local' | 'remote'
type Phase = 'idle' | 'starting' | 'running' | 'error'
type HostPhase = 'idle' | 'loading' | 'ready' | 'error'

interface GraphTarget {
  catalog: () => Promise<MediaGraphCatalog>
  configure: (configuration: MediaGraphConfiguration) => Promise<MediaGraphConfigurationResult>
  release: (sourceId: string) => Promise<void>
  dispose: () => Promise<void>
}

const MEDIAPIPE_RUNTIME_PLUGIN_ID = 'ai.moeru.mediapipe-perception'
const EMPTY_TARGETS: VrmPoseTargets = {}

const surface = ref<Surface>('preview')
const placement = ref<Placement>('remote')
const phase = ref<Phase>('idle')
const errorMessage = ref('')
const hostPhase = ref<HostPhase>('idle')
const hostError = ref('')
const platformInstanceId = ref('')

const remoteHosts = ref<string[]>([])
const remoteHostError = ref('')
const selectedHost = ref('')

const sourceChoices = ref<AvailableSource[]>([])
const providerChoices = ref<ProviderListing[]>([])
const selectedSourceId = ref('')
const selectedProviderId = ref('')
const catalog = shallowRef<MediaGraphCatalog>()
const fps = ref(10)

const canvasRef = ref<HTMLCanvasElement>()
let activeRun: SourceBackedInferenceRun<PoseFrame> | undefined
let activeTarget: GraphTarget | undefined
let activeSourceId: string | undefined
let generation = 0
let wantRunning = false

// config on the page
const config = ref({
  enabled: {
    pose: true,
    hands: true,
    face: true,
  },
})

const vrmMapping = ref({
  flipX: true,
  flipY: true,
  flipZ: false,
})

const poseFiltering = ref({
  minVisibility: 0.5,
})

const latestState = ref<PoseFrame>()
const latestPoseTargets = ref<VrmPoseTargets>()
const prevPoseTargets = ref<VrmPoseTargets>()
const prevPoseForward = ref<Vector3Like>()
const outputHz = ref(0)
let lastFrameT = 0
let smoothedHz = 0

const poseTargetRows = computed(() => {
  const targets = latestPoseTargets.value
  if (!targets)
    return []
  return Object.entries(targets).map(([bone, target]) => ({
    bone,
    text: (['dir', 'pole'] as const)
      .map((field) => {
        const v = target[field]
        return v
          ? `${field} ${v.x.toFixed(2)},${v.y.toFixed(2)},${v.z.toFixed(2)}`
          : ''
      })
      .filter(Boolean)
      .join(' · '),
  }))
})

const summary = computed(() => {
  const enabled = Object.entries(config.value.enabled)
    .filter(([, value]) => value)
    .map(([key]) => key)
    .join(', ') || 'none'

  return [
    surface.value === 'host' ? 'capture / inference host' : `preview · ${placement.value}${placement.value === 'remote' && selectedHost.value ? ` ${selectedHost.value}` : ''}`,
    `sample ${fps.value} FPS`,
    `overlay: ${enabled}`,
    phase.value === 'running'
      ? `pose ${outputHz.value.toFixed(1)} Hz`
      : null,
    latestState.value
      ? `frame ${latestState.value.width}×${latestState.value.height}`
      : null,
  ].filter(Boolean).join(' | ')
})

function requirePlatform() {
  const platform = getActivePlatformInstance()
  if (!platform)
    throw new Error('No active app platform instance is registered.')
  platformInstanceId.value = platform.instanceId
  const inference = platform.lookupSdk<InferenceApi>(INFERENCE_SDK_IDENTITY)
  if (!inference)
    throw new Error('The local inference SDK is not available.')
  return { platform, inference }
}

function localTarget(api: MultimodalSdkApi): GraphTarget {
  return {
    catalog: async () => api.catalog(),
    configure: async configuration => api.configure(configuration),
    release: sourceId => api.release(sourceId),
    dispose: async () => {},
  }
}

function isLiveVideoSource(source: AvailableSource): boolean {
  return source.kind === 'media-stream'
    && source.declaration.timing === 'live'
    && source.declaration.mediaKinds.includes('video')
}

function buildGraphConfiguration(current: MediaGraphCatalog, sourceId: string, rate: number): MediaGraphConfiguration {
  if (!Number.isFinite(rate) || rate <= 0)
    throw new Error('Sampling FPS must be a positive number.')
  const input = current.nodes.find(node => node.type === 'source.input' && node.version === 1)
  const sampler = current.nodes.find(node => node.type === VIDEO_SAMPLER_NODE_TYPE)
  const sink = current.sinks.find(candidate => candidate.id === VIRTUAL_VIDEO_SINK_ID)
  const videoInput = sampler?.inputs.find(port => port.name === 'video')
  const frameOutput = sampler?.outputs.find(port => port.name === 'frame')
  if (!input || !sampler || !videoInput || !frameOutput || !sink)
    throw new Error('The host catalog is missing source.input, video.frame-sampler or the virtual-video sink.')
  if (videoInput.kind !== 'media-stream' || frameOutput.kind !== sink.accepts.kind)
    throw new Error('The host catalog ports do not match the virtual video sink.')

  return {
    graph: {
      nodes: [
        {
          id: 'input',
          type: 'source.input',
          version: input.version,
          config: {
            accepts: {
              mediaKinds: ['video'],
              evidence: ['picture'],
              timing: 'live',
            },
          },
        },
        {
          id: 'sampler',
          type: sampler.type,
          version: sampler.version,
          config: { fps: rate },
        },
      ],
      edges: [{
        from: { node: 'input', port: 'out' },
        to: { node: 'sampler', port: 'video' },
      }],
      outputs: [{
        name: 'video',
        from: { node: 'sampler', port: 'frame' },
        overflow: 'drop-oldest',
      }],
    },
    sources: { input: sourceId },
    sink: {
      id: sink.id,
      output: 'video',
    },
  }
}

function clearPreview() {
  lastFrameT = 0
  smoothedHz = 0
  outputHz.value = 0
  latestState.value = undefined
  latestPoseTargets.value = undefined
  prevPoseTargets.value = undefined
  prevPoseForward.value = undefined

  const canvas = canvasRef.value
  canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
}

/**
 * Stops whichever run owns the current generation and releases its graph
 * source. The owner mints/releases source IDs; the preview never resolves one.
 */
async function stop() {
  generation++
  const currentRun = activeRun
  const currentTarget = activeTarget
  const currentSourceId = activeSourceId
  activeRun = undefined
  activeTarget = undefined
  activeSourceId = undefined
  clearPreview()
  phase.value = 'idle'

  if (currentRun) {
    try {
      await currentRun.stop()
    }
    catch (error) {
      console.error('Failed to stop source-backed inference:', error)
    }
  }
  if (currentTarget && currentSourceId) {
    try {
      await currentTarget.release(currentSourceId)
    }
    catch (error) {
      console.error('Failed to release virtual source:', error)
    }
  }
  if (currentTarget) {
    try {
      await currentTarget.dispose()
    }
    catch (error) {
      console.error('Failed to withdraw graph connection:', error)
    }
  }
}

async function fail(error: unknown, currentGeneration: number) {
  if (currentGeneration !== generation)
    return
  errorMessage.value = errorMessageFrom(error) ?? String(error)
  console.error('MediaPipe pipeline error:', error)
  await stop()
  if (currentGeneration === generation - 1)
    phase.value = 'error'
}

function handlePose(state: PoseFrame) {
  latestState.value = state

  if (lastFrameT > 0) {
    const dt = state.t - lastFrameT
    if (dt > 0) {
      const hz = 1000 / dt
      smoothedHz = smoothedHz ? (smoothedHz * 0.9 + hz * 0.1) : hz
    }
  }
  lastFrameT = state.t
  outputHz.value = smoothedHz

  const axis = {
    x: vrmMapping.value.flipX ? -1 : 1,
    y: vrmMapping.value.flipY ? -1 : 1,
    z: vrmMapping.value.flipZ ? -1 : 1,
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
    : EMPTY_TARGETS

  const hasAny = Object.keys(poseTargets).length > 0
  latestPoseTargets.value = hasAny ? poseTargets : undefined
  if (hasAny) {
    prevPoseTargets.value = poseTargets
    const derivedForward = poseTargets.hips?.pole ?? poseTargets.spine?.pole
    if (derivedForward)
      prevPoseForward.value = derivedForward
  }

  const canvas = canvasRef.value
  if (!canvas)
    return

  if (canvas.width !== state.width)
    canvas.width = state.width
  if (canvas.height !== state.height)
    canvas.height = state.height

  const ctx = canvas.getContext('2d')
  if (!ctx)
    return
  drawOverlay(ctx, state, config.value.enabled)
}

async function consumePose(currentRun: SourceBackedInferenceRun<PoseFrame>, currentGeneration: number) {
  try {
    for await (const state of currentRun) {
      if (currentGeneration !== generation)
        break
      handlePose(state)
    }
  }
  catch (error) {
    if (currentGeneration === generation)
      await fail(error, currentGeneration)
    return
  }
  if (currentGeneration === generation && phase.value === 'running')
    await stop()
}

function resetDiscovery() {
  catalog.value = undefined
  sourceChoices.value = []
  providerChoices.value = []
  selectedSourceId.value = ''
  selectedProviderId.value = ''
}

async function refreshRemoteHosts() {
  remoteHostError.value = ''
  try {
    const { platform, inference } = requirePlatform()
    const [instances, providers] = await Promise.all([
      listRemoteMultimodalInstances(platform),
      inference.listProviders({
        kind: 'convert',
        reads: ['image'],
        writes: 'pose',
      }),
    ])
    remoteHosts.value = filterRemoteHostsWithProviders(instances, providers)
    if (!remoteHosts.value.includes(selectedHost.value))
      selectedHost.value = remoteHosts.value[0] ?? ''
  }
  catch (error) {
    remoteHosts.value = []
    remoteHostError.value = errorMessageFrom(error) ?? String(error)
  }
}

function refreshRemoteHostsWhenVisible() {
  if (surface.value !== 'preview' || placement.value !== 'remote')
    return
  if (document.visibilityState !== 'visible')
    return
  if (phase.value === 'starting' || phase.value === 'running')
    return
  void refreshRemoteHosts()
}

async function ensureHostRuntime() {
  hostPhase.value = 'loading'
  hostError.value = ''
  try {
    await ensureMultimodalRuntimePlugin(record => record.manifest?.id === MEDIAPIPE_RUNTIME_PLUGIN_ID)
    hostPhase.value = 'ready'
  }
  catch (error) {
    hostPhase.value = 'error'
    hostError.value = errorMessageFrom(error) ?? String(error)
    throw error
  }
}

async function start() {
  if (phase.value === 'starting' || phase.value === 'running')
    return

  await stop()
  wantRunning = true
  const currentGeneration = ++generation
  phase.value = 'starting'
  errorMessage.value = ''
  clearPreview()

  let connectedTarget: GraphTarget | undefined
  try {
    const { platform, inference } = requirePlatform()

    if (placement.value === 'local') {
      await ensureMultimodalRuntimePlugin(record => record.manifest?.id === MEDIAPIPE_RUNTIME_PLUGIN_ID)
      const api = platform.lookupSdk<MultimodalSdkApi>(MULTIMODAL_SDK_IDENTITY)
      if (!api)
        throw new Error('This tab has no multimodal SDK host.')
      connectedTarget = localTarget(api)
    }
    else {
      if (!selectedHost.value)
        await refreshRemoteHosts()
      if (!selectedHost.value)
        throw new Error('No remote host is available. Set another tab to Capture / inference host.')
      const connection = await connectRemoteMultimodalGraph(platform, selectedHost.value)
      connectedTarget = {
        catalog: connection.client.catalog,
        configure: connection.client.configure,
        release: connection.client.release,
        dispose: connection.withdraw,
      }
    }

    if (currentGeneration !== generation) {
      await connectedTarget.dispose()
      return
    }
    activeTarget = connectedTarget

    const nextCatalog = await connectedTarget.catalog()
    if (currentGeneration !== generation)
      return
    catalog.value = nextCatalog
    sourceChoices.value = nextCatalog.sources.filter(isLiveVideoSource)
    if (!sourceChoices.value.some(source => source.id === selectedSourceId.value))
      selectedSourceId.value = sourceChoices.value[0]?.id ?? ''
    if (!selectedSourceId.value)
      throw new Error('The host reports no live video source. The camera source is unavailable.')

    const allProviders = await inference.listProviders({
      kind: 'convert',
      reads: ['image'],
      writes: 'pose',
    })
    if (currentGeneration !== generation)
      return
    providerChoices.value = allProviders.filter((provider) => {
      if (placement.value === 'local')
        return provider.placement === 'local'
      return provider.placement === 'remote' && provider.instanceId === selectedHost.value
    })
    if (!providerChoices.value.some(provider => provider.id === selectedProviderId.value)) {
      selectedProviderId.value = providerChoices.value.find(provider => provider.manifest.id === 'mediapipe-pose')?.id
        ?? providerChoices.value[0]?.id
        ?? ''
    }
    if (!selectedProviderId.value)
      throw new Error(`No pose provider is available for the selected ${placement.value} placement.`)

    const configuration = buildGraphConfiguration(nextCatalog, selectedSourceId.value, fps.value)
    const configured = await connectedTarget.configure(configuration)
    activeSourceId = configured.sourceId
    if (currentGeneration !== generation)
      return

    const run = await inference.runFromSource({
      providerId: selectedProviderId.value,
      sourceId: configured.sourceId,
      writes: 'pose',
    })
    activeRun = run
    if (currentGeneration !== generation) {
      await run.stop()
      return
    }

    phase.value = 'running'
    void consumePose(run, currentGeneration)
  }
  catch (error) {
    if (currentGeneration !== generation)
      return
    try {
      await stop()
    }
    finally {
      errorMessage.value = errorMessageFrom(error) ?? String(error)
      console.error('MediaPipe pipeline error:', error)
      phase.value = 'error'
    }
  }
}

async function stopFromUi() {
  wantRunning = false
  errorMessage.value = ''
  await stop()
}

watch(surface, async (next) => {
  await stop()
  if (next === 'host') {
    resetDiscovery()
    try {
      await ensureHostRuntime()
    }
    catch {}
  }
  else {
    await refreshRemoteHosts()
    if (wantRunning)
      void start()
  }
})

watch([placement, selectedHost], async () => {
  const shouldRestart = wantRunning
  await stop()
  resetDiscovery()
  if (shouldRestart && surface.value === 'preview')
    void start()
})

onMounted(() => {
  try {
    requirePlatform()
  }
  catch (error) {
    errorMessage.value = errorMessageFrom(error) ?? String(error)
    return
  }
  window.addEventListener('focus', refreshRemoteHostsWhenVisible)
  document.addEventListener('visibilitychange', refreshRemoteHostsWhenVisible)
  void refreshRemoteHosts()
})

onUnmounted(() => {
  window.removeEventListener('focus', refreshRemoteHostsWhenVisible)
  document.removeEventListener('visibilitychange', refreshRemoteHostsWhenVisible)
  void stop()
})
</script>

<template>
  <div :class="['p-4', 'space-y-4']">
    <div :class="['flex', 'items-start', 'justify-between', 'gap-3', 'flex-wrap']">
      <div>
        <div :class="['text-lg', 'font-600']">
          MediaPipe Workshop Playground
        </div>
        <div :class="['text-xs', 'text-neutral-500']">
          {{ summary }}
        </div>
      </div>
      <div :class="['flex', 'items-center', 'gap-2']">
        <button
          type="button"
          :class="[
            'rounded-lg', 'border', 'px-3', 'py-1', 'text-sm',
            surface === 'preview' ? 'border-primary-400 bg-primary-500/10' : 'border-neutral-300/50',
          ]"
          @click="surface = 'preview'"
        >
          Preview / control
        </button>
        <button
          type="button"
          :class="[
            'rounded-lg', 'border', 'px-3', 'py-1', 'text-sm',
            surface === 'host' ? 'border-primary-400 bg-primary-500/10' : 'border-neutral-300/50',
          ]"
          @click="surface = 'host'"
        >
          Capture / inference host
        </button>
      </div>
    </div>

    <div v-if="surface === 'host'" :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'dark:border-neutral-700/40', 'p-4', 'space-y-3']">
      <div :class="['font-600']">
        This tab is the capture / inference host
      </div>
      <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
        Platform instance: <span class="font-mono">{{ platformInstanceId || '…' }}</span>
      </div>
      <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
        The host owns the camera source, the remote video graph and the pose provider. Opening the virtual video source is what opens the camera; this surface does not open it just by being selected.
      </div>
      <div :class="['text-sm']">
        <span :class="['font-600']">MediaPipe runtime:</span>
        {{ hostPhase === 'ready' ? 'loaded' : hostPhase === 'loading' ? 'loading…' : hostPhase === 'error' ? 'failed' : 'not loaded' }}
      </div>
      <div v-if="hostError" :class="['text-sm', 'text-red-500', 'break-words']">
        {{ hostError }}
      </div>
      <button
        v-if="hostPhase !== 'ready'"
        type="button"
        :class="['rounded-lg', 'border', 'border-neutral-300/50', 'px-3', 'py-1', 'text-sm']"
        :disabled="hostPhase === 'loading'"
        @click="ensureHostRuntime().catch(() => {})"
      >
        Load MediaPipe host runtime
      </button>
      <div :class="['text-xs', 'text-neutral-500']">
        In the other tab, choose Preview / control → Remote. Return to that tab or click Refresh after this runtime shows loaded. Keep this tab open.
      </div>
    </div>

    <template v-else>
      <div :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'dark:border-neutral-700/40', 'p-3', 'space-y-3']">
        <div :class="['flex', 'items-center', 'gap-3', 'flex-wrap']">
          <div :class="['text-sm', 'font-600']">
            Provider placement
          </div>
          <button
            type="button"
            :class="[
              'rounded-lg', 'border', 'px-3', 'py-1', 'text-sm',
              placement === 'remote' ? 'border-primary-400 bg-primary-500/10' : 'border-neutral-300/50',
            ]"
            :disabled="phase === 'starting'"
            @click="placement = 'remote'"
          >
            Remote
          </button>
          <button
            type="button"
            :class="[
              'rounded-lg', 'border', 'px-3', 'py-1', 'text-sm',
              placement === 'local' ? 'border-primary-400 bg-primary-500/10' : 'border-neutral-300/50',
            ]"
            :disabled="phase === 'starting'"
            @click="placement = 'local'"
          >
            Local
          </button>
          <label :class="['ml-auto', 'flex', 'items-center', 'gap-2', 'text-sm']">
            <span :class="['text-neutral-500']">FPS</span>
            <input
              v-model.number="fps"
              type="number"
              min="1"
              max="60"
              :disabled="phase === 'starting' || phase === 'running'"
              :class="['w-20', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
            >
          </label>
        </div>

        <div v-if="placement === 'remote'" :class="['flex', 'items-center', 'gap-2', 'flex-wrap']">
          <label :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
            Host tab
          </label>
          <select
            v-model="selectedHost"
            :disabled="phase === 'starting' || phase === 'running'"
            :class="['rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
          >
            <option v-if="remoteHosts.length === 0" value="">
              No remote host
            </option>
            <option v-for="host in remoteHosts" :key="host" :value="host">
              {{ host }}
            </option>
          </select>
          <button
            type="button"
            :class="['rounded-lg', 'border', 'border-neutral-300/50', 'px-2', 'py-1', 'text-xs']"
            :disabled="phase === 'starting' || phase === 'running'"
            @click="refreshRemoteHosts"
          >
            Refresh
          </button>
          <div v-if="remoteHostError" :class="['text-xs', 'text-red-500', 'break-words']">
            {{ remoteHostError }}
          </div>
          <div v-else-if="remoteHosts.length === 0" :class="['text-xs', 'text-neutral-500']">
            Set another tab to Capture / inference host and wait for MediaPipe loaded, then Refresh.
          </div>
        </div>
        <div v-else :class="['text-xs', 'text-neutral-500']">
          Local placement uses this tab's camera source and loads the MediaPipe runtime here on Start.
        </div>

        <div :class="['grid', 'gap-3', 'md:grid-cols-2']">
          <label :class="['flex', 'items-center', 'justify-between', 'gap-3']">
            <span :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">Source</span>
            <select
              v-model="selectedSourceId"
              :disabled="phase === 'starting' || phase === 'running' || sourceChoices.length === 0"
              :class="['min-w-48', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
            >
              <option v-if="sourceChoices.length === 0" value="">discover on Start</option>
              <option v-for="source in sourceChoices" :key="source.id" :value="source.id">
                {{ source.label }} — {{ source.id }}
              </option>
            </select>
          </label>
          <label :class="['flex', 'items-center', 'justify-between', 'gap-3']">
            <span :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">Provider</span>
            <select
              v-model="selectedProviderId"
              :disabled="phase === 'starting' || phase === 'running' || providerChoices.length === 0"
              :class="['min-w-48', 'rounded-lg', 'border', 'border-neutral-300/60', 'bg-white', 'px-2', 'py-1', 'text-sm', 'dark:bg-neutral-900/60', 'dark:border-neutral-700/60']"
            >
              <option v-if="providerChoices.length === 0" value="">discover on Start</option>
              <option v-for="provider in providerChoices" :key="provider.id" :value="provider.id">
                {{ provider.manifest.name }} — {{ provider.id }}
              </option>
            </select>
          </label>
        </div>

        <div :class="['flex', 'items-center', 'gap-3', 'flex-wrap']">
          <button
            type="button"
            :class="['rounded-lg', 'border', 'border-primary-400', 'bg-primary-500/10', 'px-3', 'py-1', 'text-sm']"
            :disabled="phase === 'starting' || phase === 'running'"
            @click="start"
          >
            {{ phase === 'starting' ? 'Starting…' : phase === 'running' ? 'Running' : 'Start from discovery' }}
          </button>
          <button
            type="button"
            :class="['rounded-lg', 'border', 'border-neutral-300/50', 'px-3', 'py-1', 'text-sm']"
            :disabled="phase === 'idle'"
            @click="stopFromUi"
          >
            Stop
          </button>
          <span :class="['text-sm', 'text-neutral-500']">Status: {{ phase }}</span>
          <span v-if="errorMessage" :class="['text-sm', 'text-red-500', 'break-words']">
            {{ errorMessage }}
          </span>
        </div>
      </div>

      <div :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'p-3', 'space-y-3']">
        <div :class="['flex', 'items-center', 'gap-3', 'flex-wrap']">
          <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
            Overlay
          </div>
          <label :class="['flex', 'items-center', 'gap-2', 'text-sm']">
            <input v-model="config.enabled.pose" type="checkbox">
            Pose
          </label>
          <label :class="['flex', 'items-center', 'gap-2', 'text-sm']">
            <input v-model="config.enabled.hands" type="checkbox">
            Hands
          </label>
          <label :class="['flex', 'items-center', 'gap-2', 'text-sm']">
            <input v-model="config.enabled.face" type="checkbox">
            Face
          </label>
          <span :class="['ml-auto', 'text-xs', 'text-neutral-500']">
            Results arrive through the local inference API; no video crosses the instance boundary.
          </span>
        </div>

        <div :class="['flex', 'items-center', 'gap-6', 'flex-wrap']">
          <div :class="['text-sm', 'text-neutral-600', 'dark:text-neutral-300']">
            VRM Mapping
          </div>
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
      </div>

      <div :class="['grid', 'gap-4', 'lg:grid-cols-2']">
        <div :class="['rounded-2xl', 'border', 'border-neutral-300/40', 'dark:border-neutral-700/40', 'overflow-hidden']">
          <div :class="['relative', 'aspect-video', 'bg-neutral-950']">
            <canvas
              ref="canvasRef"
              :class="['absolute', 'inset-0', 'h-full', 'w-full', 'object-cover']"
            />

            <div
              :class="[
                'absolute', 'left-3', 'top-3', 'rounded-lg', 'bg-black/50', 'px-2', 'py-1',
                'text-xs', 'text-white', 'backdrop-blur',
              ]"
            >
              <div>Status: {{ phase }}</div>
              <div v-if="phase === 'running' && placement === 'remote'" :class="['text-neutral-300']">
                Remote result preview — no video received
              </div>
              <div v-if="errorMessage" :class="['max-w-80', 'text-red-300', 'break-words']">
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
              {{ phase === 'running' ? 'No targets yet — face the camera.' : 'Pipeline stopped.' }}
            </div>
          </div>
        </div>
      </div>

      <div v-if="catalog" :class="['text-xs', 'text-neutral-500', 'break-words']">
        Host catalog: {{ catalog.nodes.length }} node definitions, {{ catalog.sources.length }} sources, {{ catalog.sinks.length }} sink definitions.
      </div>
    </template>
  </div>
</template>

<route lang="yaml">
meta:
  layout: plain
</route>
