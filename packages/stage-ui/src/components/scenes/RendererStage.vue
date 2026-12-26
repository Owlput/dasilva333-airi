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

import { useStageCapture } from '../../composables/use-stage-capture'
import { useCardAvatarState } from '../../libs/model-drivers/avatar-state'
import { useModelDriverHost } from '../../libs/model-drivers/host'
import { unavailableReasonForFailure } from '../../libs/model-drivers/reason'
import { useAiriCardStore } from '../../stores/modules'
import { StickerStack } from '../scenarios/stickers'

interface SceneDisplayInfo {
  isPrimary?: boolean
  bounds?: { x?: number, y?: number, width?: number, height?: number }
  size?: { width?: number, height?: number }
}

const props = withDefaults(defineProps<{
  paused?: boolean
  // NOTICE (redesign v24): `mouthOpenSize` survives from the legacy prop set but is inert on the driver path
  // — lip-sync belongs to each driver (speech frames / its own meter). Callers still stream speaking state
  // here; a driver-facing lip-sync surface is the drivers' to design, not the host's to fake.
  mouthOpenSize?: number
  currentAudioSource?: AudioBufferSourceNode
  isWindowResizing?: boolean
  vrmActiveAnimation?: string
  vrmEffectiveIdleCycleEnabled?: boolean
  showBackground?: boolean
  /** Visibility only: hides the mounted model and leaves it loaded for an instant show. */
  showModel?: boolean
  /** Mount lifecycle: false unmounts the model and disposes the renderer's resources. */
  modelRenderingEnabled?: boolean
  monitorCount?: number
  activeMonitor?: number
  radialMenuEnabled?: boolean
  draggable?: boolean
  displays?: SceneDisplayInfo[]
}>(), {
  paused: false,
  mouthOpenSize: 0,
  isWindowResizing: false,
  vrmEffectiveIdleCycleEnabled: false,
  showBackground: true,
  showModel: true,
  modelRenderingEnabled: true,
  monitorCount: 1,
  activeMonitor: 1,
  radialMenuEnabled: true,
  draggable: undefined,
  displays: () => [],
})

const emits = defineEmits<{
  (e: 'hitAreaHover', value: { name: string, x: number, y: number, hovered: boolean } | null): void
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

const cardStore = useAiriCardStore()
const { activeCard, activeCardId } = storeToRefs(cardStore)

/** The one switch (P3-D26): the driver host is the renderer. */
const driverHost = useModelDriverHost()
const driverAdapter = computed(() => driverHost?.adapter.value)

const avatar = useCardAvatarState({
  card: () => activeCard.value,
  adapter: () => driverAdapter.value,
  adapterPending: () => !!driverHost && !driverHost.ready.value,
  // The legacy scenes are detached (redesign v24): no window renders a legacy model, so a card on the
  // legacy path is §5.6 row 3 — `UnavailableModelView` says exactly that. The switch is the host, not
  // the adapter: the adapter resolves after first paint (P3-D26).
  legacyRendererAvailable: () => false,
})

const driverId = computed(() => avatar.read.value?.binding?.driverId)
/** The pair the mount is addressed with; a stable object, so an unrelated card write cannot re-send the load. */
const driverModelKey = computed(() => {
  const binding = avatar.read.value?.binding
  return binding
    ? `${binding.driverId}\u0000${binding.modelId}\u0000${binding.profileId}`
    : ''
})
const driverModel = ref<{ modelId: string, profileId: string } | null>(null)
const driverPickerOpen = ref(false)

// Keyed by the pair: `MountHost` watches `model` by identity and would re-send the load otherwise.
watch(driverModelKey, () => {
  const binding = avatar.read.value?.binding
  driverModel.value = binding
    ? { modelId: binding.modelId, profileId: binding.profileId }
    : null
}, { immediate: true })

watch(() => props.modelRenderingEnabled, (enabled) => {
  if (!enabled)
    componentState.value = 'pending'
})

/** A mount's readiness is the stage's mounted state, whichever renderer drew the character. */
function onDriverMountState(state: RendererMountReadinessState) {
  if (state === Readiness.LOADING_MODEL)
    componentState.value = 'loading'
  else if (state === Readiness.MODEL_LOADED)
    componentState.value = 'mounted'
  else
    componentState.value = 'pending'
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

/**
 * The legacy scene that owned these two is detached (redesign v24): the selfie compositing background and the
 * region read had no driver-side equivalent, so both answer "nothing" and the callers fall back as they already
 * do for a window whose renderer has not drawn yet (same shape as `ControlStripHost`'s stub).
 */
function canvasElement() {
  return undefined
}

function readRenderTargetRegionAtClientPoint(_clientX: number, _clientY: number, _radius: number) {
  return null
}

/** A capture encodes the whole canvas, so it gets a deadline; without one a hung driver blocks the selfie. */
const CAPTURE_TIMEOUT_MS = 10_000

async function captureFrame(): Promise<Blob | null> {
  const adapter = driverAdapter.value
  const driver = driverId.value
  const model = driverModel.value
  if (adapter && driver && model) {
    const sent = await adapter.cues.send({
      cues: [
        { kind: CueKind.CAPTURE },
      ],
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

  // No adapter, driver, or bound model: the legacy scene that used to own this frame is detached
  // (redesign v24), so there is no canvas to read.
  return null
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
    <!-- The driver host is the renderer (P3-D26, detached v24): the card's binding, or the §5.6 verdict. -->
    <template v-if="modelRenderingEnabled">
      <MountHost
        v-if="driverAdapter && driverId && driverModel && avatar.state.value?.renders"
        :adapter="driverAdapter"
        :driver-id="driverId"
        :surface="RendererMountSurfaceKind.STAGE"
        :purpose="RendererMountPurpose.STAGE"
        :character-id="activeCardId"
        :model="driverModel"
        :visible="showModel"
        :paused="paused || !showModel"
        @state-change="onDriverMountState"
        @error="onDriverMountFailure"
      />
      <div v-else-if="avatar.state.value" class="h-full w-full flex items-center justify-center">
        <UnavailableModelView :state="avatar.state.value" @action="driverPickerOpen = true" />
      </div>
    </template>

    <DriverModelDialog
      v-if="driverAdapter || driverPickerOpen"
      v-model:open="driverPickerOpen"
      :adapter="driverAdapter"
      :character-id="activeCardId"
      :current-model-id="driverModel?.modelId"
      :current-profile-id="driverModel?.profileId"
      @bound="avatar.refresh()"
    />

    <DatingSimOverlay />
    <StickerStack />
    <!-- Head-Tethered Radial Menu — 5 base stage controls floating above avatar across all 4 model types -->
    <HeadTetheredRadialMenu
      v-if="radialMenuEnabled"
      v-model:open="radialMenuOpen"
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
