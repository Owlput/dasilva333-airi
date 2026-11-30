<script setup lang="ts">
import type { ContractFailure, RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'
import type { PromptConflict } from '@proj-airi/stage-renderer-sdk/host'

import { CueKind, CueSource, RendererMountReadinessState as Readiness, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { debug } from '@proj-airi/stage-shared'
import { Live2DScene, useLive2d } from '@proj-airi/stage-ui-live2d'
import { MMDScene, useMmd } from '@proj-airi/stage-ui-mmd'
import { SpineScene } from '@proj-airi/stage-ui-spine'
import { ThreeScene, useModelStore } from '@proj-airi/stage-ui-three'
import { useBroadcastChannel } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'

import DriverModelDialog from '../scenarios/settings/model-drivers/DriverModelDialog.vue'
import PromptArbitrationDialog from '../scenarios/settings/model-drivers/PromptArbitrationDialog.vue'
import UnavailableModelView from '../scenarios/settings/model-drivers/UnavailableModelView.vue'
import DatingSimOverlay from './DatingSimOverlay.vue'
import HeadTetheredCanvas2D from './HeadTetheredCanvas2D.vue'
import HeadTetheredCaption from './HeadTetheredCaption.vue'
import HeadTetheredRadialMenu from './HeadTetheredRadialMenu.vue'
import MountHost from './MountHost.vue'

import { useIdleAnimations } from '../../composables'
import { useLive2DStageAmbientMotion } from '../../features/motions/live2d'
import { useCardAvatarState } from '../../libs/model-drivers/avatar-state'
import { useModelDriverHost } from '../../libs/model-drivers/host'
import { arbitrateModelPromptForCard, reconcileModelPromptForCard } from '../../libs/model-drivers/prompt'
import { unavailableReasonForFailure } from '../../libs/model-drivers/reason'
import { useBackgroundStore } from '../../stores/background'
import { useDatingSimStore } from '../../stores/dating-sim'
import { useAiriCardStore } from '../../stores/modules'
import { useSettings } from '../../stores/settings'
import { useVHackStore } from '../../stores/vhack'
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

const vrmViewerRef = ref<InstanceType<typeof ThreeScene>>()
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()
const spineViewerRef = ref<InstanceType<typeof SpineScene>>()
const mmdViewerRef = ref<InstanceType<typeof MMDScene>>()

const settingsStore = useSettings()
const vhackStore = useVHackStore()
const cardStore = useAiriCardStore()
const { activeCard, activeCardId } = storeToRefs(cardStore)
const { updateCard } = cardStore
const {
  stageModelRenderer,
  stageViewControlsEnabled,
  live2dDisableFocus,
  live2dFollowSpeed,
  stageModelSelectedUrl,
  stageModelSelectedFile,
  stageModelSelected,
  themeColorsHue,
  themeColorsHueDynamic,
  live2dIdleAnimationEnabled,
  live2dAutoBlinkEnabled,
  live2dForceAutoBlinkEnabled,
  live2dShadowEnabled,
  live2dMaxFps,
  mmdTextureMap,
  spineDefaultMixDuration,
  spineIdleAnimationEnabled,
  spineMaxFps,
  spineRenderScale,
} = storeToRefs(settingsStore)

const vrmStore = useModelStore()

const mmdStore = useMmd()
const { previewExpression } = storeToRefs(mmdStore)

const { resolveActiveIdleAnimations } = useIdleAnimations()
const live2dActiveModelId = computed(() => stageModelRenderer.value === 'live2d' ? stageModelSelected.value : undefined)
useLive2DStageAmbientMotion({ modelId: live2dActiveModelId })

/**
 * What this stage renders, and the one switch that decides it (P3-D26).
 *
 * A window **with** a driver adapter is driver-only: the card's `extensions.airi.avatar` names the mount, and a card
 * without one resolves to §5.6 row 3 (`legacy-unavailable`) — the unavailable view, not the frozen
 * `modules.displayModelId`, which stays frozen at cutover (D10).
 *
 * A window **without** an adapter (web, Pocket) cannot host driver code at all, so the legacy scene is the only
 * renderer it will ever have and stays exactly as it was. That is the whole of the legacy renderer's remaining scope:
 * it is no longer a fallback for a card, only the renderer of a window that has no driver.
 *
 * The classification is `resolveAvatarState`, fed with the driver's status and, once the mount has answered, the
 * reason it gave. A bound card whose model the driver no longer holds (row 5) or whose profile it never had (row 7)
 * is discovered by the mount's own `LOAD` refusal rather than by a list read before it — the list is AIRI's
 * inventory, never a precondition for mounting (P3-D34) — and renders the unavailable view, not an empty mount and
 * not the frozen legacy model.
 */
const driverHost = useModelDriverHost()
const driverAdapter = computed(() => driverHost?.adapter.value)
/** The same window's prompt store; activation reconciliation needs it (§5.4). */
const promptService = computed(() => driverHost?.prompts.value)

const avatar = useCardAvatarState({
  card: () => activeCard.value,
  adapter: () => driverAdapter.value,
  // The legacy renderer survives as the **no-adapter** path: a window that can host no driver (web, Pocket) still has
  // to draw something, and it is the only renderer that window will ever have. In a window with an adapter the legacy
  // path is gone, so an unbound card is row 3 — unavailable, not silently drawn by the frozen `displayModelId`.
  // The switch is the *host*, not the adapter: the adapter resolves after first paint, and until it does the window is
  // still a driver window — falling back to the legacy scene for that moment would flash a model the driver will not
  // draw.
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

/**
 * The card a prompt conflict is standing on, and the conflict itself (§5.4).
 *
 * A disagreement between this device's publication and the card's snapshot is detected here — at activation, when
 * the mount has a model loaded — and arbitrated by the user. Nothing is injected while it stands, and nothing is
 * written until they choose.
 */
const promptConflict = ref<PromptConflict>()
/** The binding whose prompt has already been reconciled, so a re-render cannot reconcile the same pair twice. */
let reconciledFor: string | undefined

// Keep the mount's model object keyed by the pair itself: `MountHost` watches its `model` prop by identity, so a
// fresh object on every card write would make it re-send the `LoadCue` for a model that never changed.
watch(driverModelKey, () => {
  const binding = avatar.read.value?.binding
  driverModel.value = binding ? { modelId: binding.modelId, profileId: binding.profileId } : null
  // A different binding is a different prompt: forget the reconciliation, so the next activation asks again.
  reconciledFor = undefined
  promptConflict.value = undefined
}, { immediate: true })

/**
 * Reconcile once per binding, after the mount has a model (§5.4, D5).
 *
 * A seed (the card was the only copy) or a store-newer pair rewrites the card; a conflict rewrites nothing and opens
 * the arbitration surface. A failure is not shown: the next activation retries, and the card is usable either way.
 */
async function reconcilePromptAtActivation(): Promise<void> {
  const service = promptService.value
  const card = activeCard.value
  const target = activeCardId.value
  const identity = driverModel.value ? `${driverModel.value.modelId}/${driverModel.value.profileId}` : undefined
  if (!service || !card || !target || !identity || reconciledFor === identity)
    return

  reconciledFor = identity
  const result = await reconcileModelPromptForCard({ service, card })
  if (result.card !== card)
    await updateCard(target, { extensions: result.card.extensions })
  if (result.conflict && result.raise)
    promptConflict.value = result.conflict
}

/** The user's choice: one new version, the card snapshot, and the pair handed back to the driver through the service. */
async function resolvePromptConflict(winner: 'device' | 'card'): Promise<void> {
  const service = promptService.value
  const card = activeCard.value
  const conflict = promptConflict.value
  if (!service || !card || !conflict)
    return

  const result = await arbitrateModelPromptForCard({ service, card, winner, conflict })
  if (result.ok)
    await updateCard(activeCardId.value, { extensions: result.value.card.extensions })
  promptConflict.value = undefined
}

/**
 * A driver mount's readiness becomes this stage's mounted state, exactly as a legacy scene's `v-model:state` does —
 * the ready broadcast other windows wait on must not depend on which path drew the character.
 */
function onDriverMountState(state: RendererMountReadinessState) {
  if (state !== Readiness.MODEL_LOADED)
    return
  componentState.value = 'mounted'
  // Activation is the one moment the card and the store are compared; the mount has a model, so the pair exists.
  void reconcilePromptAtActivation().catch(() => {})
}

/**
 * What the mount answered about this binding.
 *
 * The driver's `LOAD` is the authority on rows 5 and 7 (P3-D34): a refusal here becomes the §5.6 verdict, and the
 * mount is replaced by `UnavailableModelView`. A failure that names no reason — a deadline, a closed window — is
 * not a verdict: the mount keeps its own banner, because swapping it out would abort a load that may still arrive.
 */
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

const resolvedIdleAnimations = computed(() => {
  return resolveActiveIdleAnimations(activeCard.value, stageModelSelected.value)
})

const reducedRenderScale = computed(() => {
  const nextScale = Math.min(vrmStore.renderScale, 0.75)
  return Math.max(0.5, nextScale)
})

const effectiveDraggable = computed(() => {
  if (props.draggable !== undefined)
    return props.draggable
  return stageViewControlsEnabled.value
})

function canvasElement() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.canvasElement()
  else if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.canvasElement()
  else if (stageModelRenderer.value === 'spine')
    return spineViewerRef.value?.canvasElement()
  else if (stageModelRenderer.value === 'mmd')
    return mmdViewerRef.value?.canvasElement()
}

function readRenderTargetRegionAtClientPoint(clientX: number, clientY: number, radius: number) {
  if (stageModelRenderer.value !== 'vrm')
    return null
  return vrmViewerRef.value?.readRenderTargetRegionAtClientPoint?.(clientX, clientY, radius) ?? null
}

/** A capture encodes the whole canvas, so it gets a deadline; without one a hung driver blocks the selfie. */
const CAPTURE_TIMEOUT_MS = 10_000

async function captureFrame(): Promise<Blob | null> {
  // Drivers capture through the contract; the legacy refs below are the no-adapter path's.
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

  debug('[RendererStage] captureFrame() called. stageModelRenderer:', stageModelRenderer.value)
  debug('[RendererStage] live2dSceneRef.value:', live2dSceneRef.value)
  debug('[RendererStage] vrmViewerRef.value:', vrmViewerRef.value)
  debug('[RendererStage] spineViewerRef.value:', spineViewerRef.value)
  debug('[RendererStage] mmdViewerRef.value:', mmdViewerRef.value)

  if (stageModelRenderer.value === 'live2d') {
    if (!live2dSceneRef.value) {
      debug('[RendererStage] Cannot capture: live2dSceneRef.value is falsy')
      return null
    }
    debug('[RendererStage] Invoking captureFrame() on Live2D scene')
    return live2dSceneRef.value.captureFrame() ?? null
  }
  else if (stageModelRenderer.value === 'vrm') {
    if (!vrmViewerRef.value) {
      debug('[RendererStage] Cannot capture: vrmViewerRef.value is falsy')
      return null
    }
    debug('[RendererStage] Invoking captureFrame() on Three (VRM) scene')
    return vrmViewerRef.value.captureFrame() ?? null
  }
  else if (stageModelRenderer.value === 'spine') {
    if (!spineViewerRef.value) {
      debug('[RendererStage] Cannot capture: spineViewerRef.value is falsy')
      return null
    }
    debug('[RendererStage] Invoking captureFrame() on Spine scene')
    return spineViewerRef.value.captureFrame() ?? null
  }
  else if (stageModelRenderer.value === 'mmd') {
    if (!mmdViewerRef.value) {
      debug('[RendererStage] Cannot capture: mmdViewerRef.value is falsy')
      return null
    }
    debug('[RendererStage] Invoking captureFrame() on MMD scene')
    return mmdViewerRef.value.captureFrame() ?? null
  }
  debug('[RendererStage] Cannot capture: unsupported renderer format:', stageModelRenderer.value)
  return null
}

async function compositeBg(modelCanvas: HTMLCanvasElement, bgUrl: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = modelCanvas.width
      canvas.height = modelCanvas.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(null)
        return
      }

      // Draw background keeping cover aspect ratio
      const canvasRatio = canvas.width / canvas.height
      const imgRatio = img.width / img.height
      let drawWidth = canvas.width
      let drawHeight = canvas.height
      let offsetX = 0
      let offsetY = 0

      if (imgRatio > canvasRatio) {
        drawWidth = canvas.height * imgRatio
        offsetX = (canvas.width - drawWidth) / 2
      }
      else {
        drawHeight = canvas.width / imgRatio
        offsetY = (canvas.height - drawHeight) / 2
      }

      ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight)

      // Draw model canvas on top
      ctx.drawImage(modelCanvas, 0, 0)

      canvas.toBlob(resolve, 'image/png')
    }
    img.onerror = () => {
      console.error('[RendererStage] Failed to load background image for composition:', bgUrl)
      resolve(null)
    }
    img.src = bgUrl
  })
}

async function cropScreenshot(screenshotBlob: Blob, cropLeft: number, cropTop: number, cropSize: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const dpr = img.width / window.innerWidth
      const canvas = document.createElement('canvas')
      canvas.width = cropSize * dpr
      canvas.height = cropSize * dpr
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(null)
        return
      }

      const sX = cropLeft * dpr
      const sY = cropTop * dpr
      const sWidth = cropSize * dpr
      const sHeight = cropSize * dpr

      ctx.drawImage(img, sX, sY, sWidth, sHeight, 0, 0, cropSize * dpr, cropSize * dpr)
      canvas.toBlob(resolve, 'image/png')
    }
    img.onerror = () => {
      console.error('[RendererStage] Failed to load screenshot for cropping')
      resolve(null)
    }
    img.src = URL.createObjectURL(screenshotBlob)
  })
}

const backgroundStore = useBackgroundStore()
const { data: stageCaptureSignal } = useBroadcastChannel<{ characterId: string, includeBg: boolean, channelId?: string }, { characterId: string, includeBg: boolean, channelId?: string }>({ name: 'airi:stage-capture' })
watch(stageCaptureSignal, async (val) => {
  const rawVal = toRaw(val)
  debug('[RendererStage] received stage capture broadcast signal (raw):', rawVal)
  if (rawVal?.characterId) {
    try {
      const includeBg = rawVal.includeBg ?? true
      let blob: Blob | null = null

      if (includeBg) {
        if (typeof window !== 'undefined' && (window as any).electron?.ipcRenderer) {
          debug('[RendererStage] Taking stage window screenshot via Electron IPC')
          try {
            const buffer = await (window as any).electron.ipcRenderer.invoke('stage:capture-window')
            if (buffer) {
              const rawBlob = new Blob([buffer], { type: 'image/png' })
              const windowWidth = window.innerWidth
              const windowHeight = window.innerHeight
              const cropSizeVal = Math.min(windowWidth * 0.95, windowHeight * 0.95)
              const cropLeftVal = (windowWidth - cropSizeVal) / 2
              const cropTopVal = Math.min(windowHeight * 0.15, windowHeight - cropSizeVal)

              debug('[RendererStage] Cropping window screenshot to:', { cropLeftVal, cropTopVal, cropSizeVal })
              blob = await cropScreenshot(rawBlob, cropLeftVal, cropTopVal, cropSizeVal)
            }
          }
          catch (ipcErr) {
            console.error('[RendererStage] Failed capturing stage window via IPC:', ipcErr)
          }
        }

        // Fallback to compositing model canvas with background image if IPC is not available or failed
        if (!blob && backgroundStore.activeBackgroundUrl) {
          const canvas = canvasElement()
          if (canvas) {
            debug('[RendererStage] Fallback: Compositing model canvas with background:', backgroundStore.activeBackgroundUrl)
            blob = await compositeBg(canvas, backgroundStore.activeBackgroundUrl)
          }
        }
      }

      if (!blob) {
        debug('[RendererStage] Fetching standard model-only frame capture')
        blob = await captureFrame() as Blob | null
      }

      debug('[RendererStage] captureFrame completed. Returned blob:', blob)
      if (blob) {
        const title = `Selfie - ${new Date().toLocaleString()}`
        const metadata = rawVal.channelId ? { discordChannelId: rawVal.channelId } : undefined
        await backgroundStore.addBackground('selfie', blob, title, undefined, rawVal.characterId, undefined, undefined, undefined, metadata)
        debug('[RendererStage] successfully added selfie background to store.')
      }
      else {
        debug('[RendererStage] captureFrame returned a falsy or empty blob:', blob)
      }
    }
    catch (err) {
      console.error('[RendererStage] error during stage capture flow:', err)
    }
  }
  else {
    debug('[RendererStage] Broadcast signal missing characterId. val:', rawVal)
  }
})

// Dating Sim DSL event handlers — bridge custom window events from the DSL pipeline to Live2D store
function handleTriggerMotion(e: Event) {
  const detail = (e as CustomEvent).detail
  useLive2d().currentMotion = { group: detail }
}
function handleClearExp() {
  useLive2d().activeExpressions = {}
}
function handleMotionsEnable(e: Event) {
  const detail = (e as CustomEvent).detail
  settingsStore.live2dIdleAnimationEnabled = detail
}
function handleChangeCos(e: Event) {
  const detail = (e as CustomEvent).detail
  settingsStore.stageModelSelectedUrl = detail
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('dating-sim:trigger-motion', handleTriggerMotion)
    window.addEventListener('dating-sim:clear-exp', handleClearExp)
    window.addEventListener('dating-sim:motions-enable', handleMotionsEnable)
    window.addEventListener('dating-sim:change-cos', handleChangeCos)

    if ((window as any).electron) {
      try {
        if (typeof (window as any).electron.ipcRenderer.removeAllListeners === 'function') {
          (window as any).electron.ipcRenderer.removeAllListeners('dating-sim-toggle')
        }
      }
      catch (e) {
        debug('[RendererStage] Failed to remove dating-sim-toggle listeners', e)
      }

      const removeListener = (window as any).electron.ipcRenderer.on('dating-sim-toggle', () => {
        const ds = useDatingSimStore()
        ds.toggleDatingSim()
      })

      onUnmounted(() => {
        if (removeListener)
          removeListener()
      })
    }
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('dating-sim:trigger-motion', handleTriggerMotion)
    window.removeEventListener('dating-sim:clear-exp', handleClearExp)
    window.removeEventListener('dating-sim:motions-enable', handleMotionsEnable)
    window.removeEventListener('dating-sim:change-cos', handleChangeCos)

    if ((window as any).electron) {
      (window as any).electron.ipcRenderer.removeAllListeners('dating-sim-toggle')
    }
  }
})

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
  vrmViewerRef,
  live2dSceneRef,
  spineViewerRef,
  mmdViewerRef,
  radialMenuOpen,
})
</script>

<template>
  <div
    class="relative h-full w-full"
    @pointerdown="onStagePointerDown"
    @contextmenu="onStageContextMenu"
  >
    <!--
      No host, no driver: this window's only renderer. It is selected by `stageModelRenderer` and drawn from the frozen
      `modules.displayModelId`, which is exactly what it was before the driver existed. A window that provided a host is
      driver-only from that moment, even while its adapter is still bootstrapping (P3-D26).
    -->
    <template v-if="!driverHost">
      <Live2DScene
        v-if="stageModelRenderer === 'live2d'"
        ref="live2dSceneRef"
        v-model:state="componentState"
        :class="['min-w-50% <lg:full', 'h-full w-full flex-1']"
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :model-file="stageModelSelectedFile"
        :focus-at="focusAt"
        :mouth-open-size="mouthOpenSize"
        :paused="paused"
        :x-offset="xOffset"
        :y-offset="yOffset"
        :scale="scale"
        :disable-focus-at="live2dDisableFocus"
        :follow-speed="live2dFollowSpeed"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        :live2d-idle-animation-enabled="live2dIdleAnimationEnabled"
        :live2d-auto-blink-enabled="live2dAutoBlinkEnabled"
        :live2d-force-auto-blink-enabled="live2dForceAutoBlinkEnabled"
        :live2d-shadow-enabled="live2dShadowEnabled"
        :live2d-max-fps="live2dMaxFps"
        :idle-animations="resolvedIdleAnimations"
        :draggable="effectiveDraggable"
        :interaction-mode="vrmStore.interactionMode === 'tactile' ? 'tactile' : 'orbit'"
        @scale-change="(val) => emits('scaleChange', val)"
        @offset-change="(val) => emits('offsetChange', val)"
        @hit-area-hover="(val) => emits('hitAreaHover', val)"
      />
      <ThreeScene
        v-if="stageModelRenderer === 'vrm' && stageModelSelectedUrl"
        v-slot
        ref="vrmViewerRef"
        v-model:state="componentState"
        :mouth-open-size="mouthOpenSize"
        :model-src="stageModelSelectedUrl"
        :model-identity="stageModelSelected"
        :idle-animation="props.vrmActiveAnimation"
        :idle-animations="resolvedIdleAnimations"
        :idle-cycle-enabled="props.vrmEffectiveIdleCycleEnabled"
        :render-scale-override="isWindowResizing ? reducedRenderScale : undefined"
        :class="['min-w-50% <lg:full', 'h-full w-full flex-1']"
        :paused="paused"
        :show-axes="false"
        :current-audio-source="currentAudioSource"
        :scale="scale !== undefined ? Number(scale) : undefined"
        :x-offset="xOffset !== undefined ? Number(xOffset) : undefined"
        :y-offset="yOffset !== undefined ? Number(yOffset) : undefined"
        :draggable="effectiveDraggable"
        @error="console.error"
        @binary-loaded="vhackStore.setSourceArrayBuffer"
        @finished="emits('animationFinished')"
        @play-status="(status) => emits('animationPlayStatus', status)"
        @scale-change="(val) => emits('scaleChange', val)"
        @offset-change="(val) => emits('offsetChange', val)"
      />
      <SpineScene
        v-if="stageModelRenderer === 'spine'"
        ref="spineViewerRef"
        v-model:state="componentState"
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :class="['min-w-50% <lg:full', 'h-full w-full flex-1']"
        :paused="paused"
        :interaction-mode="vrmStore.interactionMode === 'tactile' ? 'tactile' : 'orbit'"
        :x-offset="xOffset"
        :y-offset="yOffset"
        :scale="scale !== undefined ? Number(scale) : undefined"
        :default-mix-duration="spineDefaultMixDuration"
        :idle-animation-enabled="spineIdleAnimationEnabled"
        :max-fps="spineMaxFps"
        :render-scale="spineRenderScale"
        :draggable="effectiveDraggable"
        :idle-animations="resolvedIdleAnimations"
        :mouth-open-size="mouthOpenSize"
        @scale-change="(val) => emits('scaleChange', val)"
        @offset-change="(val) => emits('offsetChange', val)"
        @hit-area-hover="(val) => emits('hitAreaHover', val)"
      />
      <MMDScene
        v-if="stageModelRenderer === 'mmd' && stageModelSelectedUrl"
        v-slot
        ref="mmdViewerRef"
        v-model:state="componentState"
        :class="['min-w-50% <lg:full', 'h-full w-full flex-1']"
        :model-src="stageModelSelectedUrl"
        :paused="paused"
        :mouth-open-size="mouthOpenSize"
        :texture-map="mmdTextureMap"
        :scale="scale !== undefined ? Number(scale) : undefined"
        :position-x="xOffset !== undefined ? Number(xOffset) : undefined"
        :position-y="yOffset !== undefined ? Number(yOffset) : undefined"
        :interaction-mode="vrmStore.interactionMode"
        :idle-animations="resolvedIdleAnimations"
        :draggable="effectiveDraggable"
        :cursor-position="focusAt"
        :preview-expression="previewExpression || undefined"
        @error="console.error"
        @scale-change="(val) => emits('scaleChange', val)"
        @offset-change="(val) => emits('offsetChange', val)"
      />
      <!--
      Head-tethered caption plank — in-scene comic speech bubble that follows
      the model's head pose. Live2D-only in MVP. Lives outside the model
      components so it stays alive across their remounts; the adapter hooks
      the Live2D store's active model.

      NOTICE: `:live2d-scene-ref` passes the *component instance*, not the
      resolved PIXI app. HeadTetheredCaption polls `live2dApp()` lazily to
      cope with the canvas booting after the model.
    -->
      <HeadTetheredCaption
        v-if="stageModelRenderer === 'live2d' && settingsStore.headTetheredCaptionEnabled"
        :live2d-scene-ref="live2dSceneRef"
      />
      <HeadTetheredCanvas2D
        v-if="(stageModelRenderer === 'vrm' || stageModelRenderer === 'mmd' || stageModelRenderer === 'spine') && settingsStore.headTetheredCaptionEnabled"
        :scene-ref="stageModelRenderer === 'vrm' ? vrmViewerRef : stageModelRenderer === 'mmd' ? mmdViewerRef : spineViewerRef"
      />
    </template>
    <template v-else>
      <!--
        Driver-only: one mount, addressed by the card's binding. There is no legacy branch behind it to fall back to, so
        a card that cannot resolve to a renderable binding gets the §5.6 verdict instead of a second renderer.
      -->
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

    <!--
      Prompt arbitration (§5.4): while a conflict stands nothing is injected, so this is the only way to resolve it.
      Rendered by the stage because activation is where the disagreement is detected; the dialog owns its overlay,
      so this branch says nothing about how a modal looks.
    -->
    <PromptArbitrationDialog
      v-if="promptConflict"
      :character-name="activeCard?.name"
      :conflict="promptConflict"
      @resolve="resolvePromptConflict"
    />
    <DatingSimOverlay />
    <StickerStack />
    <!-- Head-Tethered Radial Menu — 5 base stage controls floating above avatar across all 4 model types -->
    <HeadTetheredRadialMenu
      v-if="radialMenuEnabled"
      v-model:open="radialMenuOpen"
      :scene-ref="stageModelRenderer === 'vrm' ? vrmViewerRef : stageModelRenderer === 'mmd' ? mmdViewerRef : spineViewerRef"
      :live2d-scene-ref="live2dSceneRef"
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
