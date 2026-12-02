<script setup lang="ts">
import type { ContractFailure, RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'

import { CueKind, CueSource, RendererMountReadinessState as Readiness, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { debug } from '@proj-airi/stage-shared'
import { useBroadcastChannel } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, nextTick, ref, watch } from 'vue'

import DriverModelDialog from '../scenarios/settings/model-drivers/DriverModelDialog.vue'
import UnavailableModelView from '../scenarios/settings/model-drivers/UnavailableModelView.vue'
import DatingSimOverlay from './DatingSimOverlay.vue'
import HeadTetheredRadialMenu from './HeadTetheredRadialMenu.vue'
import MountHost from './MountHost.vue'
import RendererStageLegacy from './RendererStageLegacy.vue'

import { useStageCapture } from '../../composables/use-stage-capture'
import { useCardAvatarState } from '../../libs/model-drivers/avatar-state'
import { useModelDriverHost } from '../../libs/model-drivers/host'
import { unavailableReasonForFailure } from '../../libs/model-drivers/reason'
import { useAiriCardStore } from '../../stores/modules'
import { useSettings } from '../../stores/settings'
import { StickerStack } from '../scenarios/stickers'

const props = withDefaults(defineProps<{
  paused?: boolean
  focusAt: { x: number, y: number }
  xOffset?: number | string
  yOffset?: number | string
  scale?: number
  mouthOpenSize?: number
  currentAudioSource?: AudioBufferSourceNode
  isWindowResizing?: boolean
  vrmActiveAnimation?: string
  vrmEffectiveIdleCycleEnabled?: boolean
  showBackground?: boolean
  showModel?: boolean
  monitorCount?: number
  activeMonitor?: number
  radialMenuEnabled?: boolean
  draggable?: boolean
  displays?: any[]
}>(), {
  paused: false,
  scale: 1,
  mouthOpenSize: 0,
  isWindowResizing: false,
  vrmEffectiveIdleCycleEnabled: false,
  showBackground: true,
  showModel: true,
  monitorCount: 1,
  activeMonitor: 1,
  radialMenuEnabled: true,
  draggable: undefined,
  displays: () => [],
})

const emits = defineEmits<{
  (e: 'hitAreaHover', value: { name: string, x: number, y: number, hovered: boolean } | null): void
  (e: 'scaleChange', value: number): void
  (e: 'offsetChange', value: { x: number, y: number }): void
  (e: 'animationFinished'): void
  (e: 'animationPlayStatus', status: { duration: number, url: string }): void
  (e: 'applyPreset', preset: 'mini' | 'medium' | 'large' | 'full'): void
  (e: 'applyAlignment', alignment: string): void
  (e: 'hideStage'): void
  (e: 'selectMonitor', monitorId: number): void
  (e: 'update:showBackground', val: boolean): void
  (e: 'update:showModel', val: boolean): void
}>()

debug('[RendererStage.vue] Setup loaded with stage capture listener')

const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

/** The legacy scene renderer: mounted only in a window with no driver host (P3-D26). */
const legacyStageRef = ref<InstanceType<typeof RendererStageLegacy>>()

const settingsStore = useSettings()
const cardStore = useAiriCardStore()
const { activeCard, activeCardId } = storeToRefs(cardStore)
const { stageModelRenderer } = storeToRefs(settingsStore)

/** Scene instances for the radial menu; getters, so a scene mounted later still reaches the prop. */
const live2dScene = computed(() => legacyStageRef.value?.getLive2dScene())
const vrmScene = computed(() => legacyStageRef.value?.getVrmScene())
const spineScene = computed(() => legacyStageRef.value?.getSpineScene())
const mmdScene = computed(() => legacyStageRef.value?.getMmdScene())
const radialScene = computed(() =>
  stageModelRenderer.value === 'vrm'
    ? vrmScene.value
    : stageModelRenderer.value === 'mmd' ? mmdScene.value : spineScene.value)

/** The one switch (P3-D26): a window with a driver host never renders the legacy scenes. */
const driverHost = useModelDriverHost()
const driverAdapter = computed(() => driverHost?.adapter.value)

const avatar = useCardAvatarState({
  card: () => activeCard.value,
  adapter: () => driverAdapter.value,
  // The switch is the host, not the adapter: the adapter resolves after first paint (P3-D26).
  legacyRendererAvailable: () => !driverHost,
})

const driverId = computed(() => avatar.read.value?.binding?.driverId)
/** The pair the mount is addressed with; a stable object, so an unrelated card write cannot re-send the load. */
const driverModelKey = computed(() => {
  const binding = avatar.read.value?.binding
  return binding ? `${binding.driverId}\u0000${binding.modelId}\u0000${binding.profileId}` : ''
})
const driverModel = ref<{ modelId: string, profileId: string } | null>(null)
const driverPickerOpen = ref(false)

// Keyed by the pair: `MountHost` watches `model` by identity and would re-send the load otherwise.
watch(driverModelKey, () => {
  const binding = avatar.read.value?.binding
  driverModel.value = binding ? { modelId: binding.modelId, profileId: binding.profileId } : null
}, { immediate: true })

/** A mount's readiness is the stage's mounted state, whichever renderer drew the character. */
function onDriverMountState(state: RendererMountReadinessState) {
  if (state === Readiness.MODEL_LOADED)
    componentState.value = 'mounted'
}

/** Rows 5/7 only (P3-D34); any other failure keeps the mount's own banner. */
function onDriverMountFailure(failure: ContractFailure) {
  const reason = unavailableReasonForFailure(failure)
  if (reason)
    avatar.reportRefusal(reason)
}

const { data: stageModelQuery, post: postStageModelReady } = useBroadcastChannel<string, string>({ name: 'airi-stage-model-ready' })
watch(componentState, (state) => {
  debug('[RendererStage] componentState changed:', state)
  if (state === 'mounted') {
    debug('[RendererStage] Model is mounted, posting ready signal to airi-stage-model-ready')
    postStageModelReady('ready')
  }
}, { immediate: true })

watch(stageModelQuery, (msg) => {
  if (msg === 'query' && componentState.value === 'mounted') {
    debug('[RendererStage] Model is already mounted, responding to ready query')
    postStageModelReady('ready')
  }
})

watch(() => activeCard.value?.extensions?.airi?.active_concepts, async (newConcepts) => {
  debug('[RendererStage] Active concepts changed:', newConcepts)
  await nextTick()
  if (componentState.value === 'mounted') {
    debug('[RendererStage] Model is already mounted for concept change, posting ready signal immediately')
    postStageModelReady('ready')
  }
}, { deep: true })

/** Forwarded from the legacy child: the selfie compositing fallback and the exposed surface address a canvas. */
function canvasElement() {
  return legacyStageRef.value?.canvasElement()
}

function readRenderTargetRegionAtClientPoint(clientX: number, clientY: number, radius: number) {
  return legacyStageRef.value?.readRenderTargetRegionAtClientPoint(clientX, clientY, radius) ?? null
}

/** A capture encodes the whole canvas, so it gets a deadline; without one a hung driver blocks the selfie. */
const CAPTURE_TIMEOUT_MS = 10_000

async function captureFrame(): Promise<Blob | null> {
  const adapter = driverAdapter.value
  const driver = driverId.value
  const model = driverModel.value
  if (adapter && driver && model) {
    const sent = await adapter.cues.send({
      cues: [{ kind: CueKind.CAPTURE }],
      source: CueSource.HOST,
      override: true,
      // This window's own stage mount: another window's stage must not answer a selfie.
      target: {
        modelDriverId: driver,
        surface: RendererMountSurfaceKind.STAGE,
        purpose: RendererMountPurpose.STAGE,
      },
    }, { timeoutMs: CAPTURE_TIMEOUT_MS })
    if (!sent.ok)
      return null

    const settled = await sent.value.settled
    if (!settled.ok)
      return null

    const captured = settled.value.results.find(result => result.status === 'resolved' && result.value.kind === CueKind.CAPTURE)
    if (!captured || captured.status !== 'resolved' || captured.value.kind !== CueKind.CAPTURE)
      return null

    // The host checks this too; here it is the last point before the payload becomes an image.
    const data = captured.value.data
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data))
      return null

    return new Blob([data], { type: captured.value.mime })
  }

  // No host and no binding: this window's only renderer is the legacy scene, and it owns the frame.
  return legacyStageRef.value?.captureFrame() ?? null
}

// Selfie requests from other windows; the flow lives in `useStageCapture`.
useStageCapture({ canvasElement, captureModelFrame: captureFrame })

const radialMenuOpen = ref(false)
let pointerDownPos = { x: 0, y: 0 }

function onStagePointerDown(e: PointerEvent) {
  pointerDownPos = { x: e.clientX, y: e.clientY }
}

function onStageContextMenu(e: MouseEvent) {
  if (!props.radialMenuEnabled)
    return
  const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y)
  if (dist > 8)
    return
  e.preventDefault()
  e.stopPropagation()
  radialMenuOpen.value = !radialMenuOpen.value
}

defineExpose({
  canvasElement,
  captureFrame,
  readRenderTargetRegionAtClientPoint,
  radialMenuOpen,
})
</script>

<template>
  <div
    class="relative h-full w-full"
    @pointerdown="onStagePointerDown"
    @contextmenu="onStageContextMenu"
  >
    <!-- No driver host: the legacy scenes are this window's only renderer (P3-D26). -->
    <RendererStageLegacy
      v-if="!driverHost"
      ref="legacyStageRef"
      v-model:state="componentState"
      :paused="paused"
      :focus-at="focusAt"
      :x-offset="xOffset"
      :y-offset="yOffset"
      :scale="scale"
      :mouth-open-size="mouthOpenSize"
      :current-audio-source="currentAudioSource"
      :is-window-resizing="isWindowResizing"
      :vrm-active-animation="vrmActiveAnimation"
      :vrm-effective-idle-cycle-enabled="vrmEffectiveIdleCycleEnabled"
      :draggable="draggable"
      @scale-change="(val) => emits('scaleChange', val)"
      @offset-change="(val) => emits('offsetChange', val)"
      @hit-area-hover="(val) => emits('hitAreaHover', val)"
      @animation-finished="emits('animationFinished')"
      @animation-play-status="(status) => emits('animationPlayStatus', status)"
    />
    <template v-else>
      <!-- Driver host: the card's binding, or the §5.6 verdict. -->
      <MountHost
        v-if="driverAdapter && driverId && driverModel && avatar.state.value?.renders"
        :adapter="driverAdapter"
        :driver-id="driverId"
        :surface="RendererMountSurfaceKind.STAGE"
        :purpose="RendererMountPurpose.STAGE"
        :character-id="activeCardId"
        :model="driverModel"
        :visible="showModel"
        :paused="paused"
        @state-change="onDriverMountState"
        @error="onDriverMountFailure"
      />
      <div v-else-if="avatar.state.value" class="h-full w-full flex items-center justify-center">
        <UnavailableModelView :state="avatar.state.value" @action="driverPickerOpen = true" />
      </div>
    </template>

    <DriverModelDialog
      v-if="driverAdapter"
      v-model:open="driverPickerOpen"
      :adapter="driverAdapter"
      :character-id="activeCardId"
      :current-model-id="driverModel?.modelId"
      :current-profile-id="driverModel?.profileId"
      :unavailable-reason="avatar.state.value?.reason"
      @bound="avatar.refresh()"
    />

    <DatingSimOverlay />
    <StickerStack />
    <!-- Head-Tethered Radial Menu — 5 base stage controls floating above avatar across all 4 model types -->
    <HeadTetheredRadialMenu
      v-if="radialMenuEnabled"
      v-model:open="radialMenuOpen"
      :scene-ref="radialScene"
      :live2d-scene-ref="live2dScene"
      :stage-model-renderer="stageModelRenderer"
      :show-background="showBackground"
      :show-model="showModel"
      :monitor-count="monitorCount"
      :active-monitor="activeMonitor"
      :displays="props.displays"
      @update:show-background="(val) => emits('update:showBackground', val)"
      @update:show-model="(val) => emits('update:showModel', val)"
      @apply-preset="(preset) => emits('applyPreset', preset)"
      @apply-alignment="(alignment) => emits('applyAlignment', alignment)"
      @hide-stage="() => emits('hideStage')"
      @select-monitor="(id) => emits('selectMonitor', id)"
    />
  </div>
</template>
