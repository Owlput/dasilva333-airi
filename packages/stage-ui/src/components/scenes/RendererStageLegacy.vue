<script setup lang="ts">
import { debug } from '@proj-airi/stage-shared'
import { Live2DScene, useLive2d } from '@proj-airi/stage-ui-live2d'
import { MMDScene, useMmd } from '@proj-airi/stage-ui-mmd'
import { SpineScene } from '@proj-airi/stage-ui-spine'
import { ThreeScene, useModelStore } from '@proj-airi/stage-ui-three'
import { storeToRefs } from 'pinia'
import { computed, onMounted, onUnmounted, ref } from 'vue'

import HeadTetheredCanvas2D from './HeadTetheredCanvas2D.vue'
import HeadTetheredCaption from './HeadTetheredCaption.vue'

import { useIdleAnimations } from '../../composables'
import { useLive2DStageAmbientMotion } from '../../features/motions/live2d'
import { useDatingSimStore } from '../../stores/dating-sim'
import { useAiriCardStore } from '../../stores/modules'
import { useSettings } from '../../stores/settings'
import { useVHackStore } from '../../stores/vhack'

/** The legacy scene renderer: the four format scenes, for a window with no model-driver host (P3-D26). */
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
  draggable?: boolean
}>(), {
  paused: false,
  scale: 1,
  mouthOpenSize: 0,
  isWindowResizing: false,
  vrmEffectiveIdleCycleEnabled: false,
  draggable: undefined,
})

const emits = defineEmits<{
  (e: 'hitAreaHover', value: { name: string, x: number, y: number, hovered: boolean } | null): void
  (e: 'scaleChange', value: number): void
  (e: 'offsetChange', value: { x: number, y: number }): void
  (e: 'animationFinished'): void
  (e: 'animationPlayStatus', status: { duration: number, url: string }): void
}>()

/** The stage's mounted state, two-way: the scenes report it and `RendererStage` broadcasts it. */
const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

const vrmViewerRef = ref<InstanceType<typeof ThreeScene>>()
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()
const spineViewerRef = ref<InstanceType<typeof SpineScene>>()
const mmdViewerRef = ref<InstanceType<typeof MMDScene>>()

const settingsStore = useSettings()
const vhackStore = useVHackStore()
const cardStore = useAiriCardStore()
const { activeCard } = storeToRefs(cardStore)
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

async function captureFrame(): Promise<Blob | null> {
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

// Dating Sim DSL bridge: window events from the DSL pipeline to the legacy Live2D store and settings.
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

// Main-process toggle for the dating sim; the overlay itself is rendered by `RendererStage`.
function onDatingSimToggle() {
  useDatingSimStore().toggleDatingSim()
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('dating-sim:trigger-motion', handleTriggerMotion)
    window.addEventListener('dating-sim:clear-exp', handleClearExp)
    window.addEventListener('dating-sim:motions-enable', handleMotionsEnable)
    window.addEventListener('dating-sim:change-cos', handleChangeCos)

    const ipcRenderer = (window as any).electron?.ipcRenderer
    if (ipcRenderer) {
      try {
        ipcRenderer.removeAllListeners?.('dating-sim-toggle')
        ipcRenderer.on('dating-sim-toggle', onDatingSimToggle)
      }
      catch (e) {
        debug('[RendererStageLegacy] Failed to register dating-sim-toggle listener', e)
      }
    }
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('dating-sim:trigger-motion', handleTriggerMotion)
    window.removeEventListener('dating-sim:clear-exp', handleClearExp)
    window.removeEventListener('dating-sim:motions-enable', handleMotionsEnable)
    window.removeEventListener('dating-sim:change-cos', handleChangeCos)
    ;(window as any).electron?.ipcRenderer?.removeAllListeners?.('dating-sim-toggle')
  }
})

// Getters, not refs: `RendererStage`'s overlays must read the instance mounted now, not the one captured at bind time.
defineExpose({
  canvasElement,
  captureFrame,
  readRenderTargetRegionAtClientPoint,
  getLive2dScene: () => live2dSceneRef.value,
  getVrmScene: () => vrmViewerRef.value,
  getSpineScene: () => spineViewerRef.value,
  getMmdScene: () => mmdViewerRef.value,
})
</script>

<template>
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
  <!-- Head-tethered caption. Passes the component instance; it polls `live2dApp()` itself while the canvas boots. -->
  <HeadTetheredCaption
    v-if="stageModelRenderer === 'live2d' && settingsStore.headTetheredCaptionEnabled"
    :live2d-scene-ref="live2dSceneRef"
  />
  <HeadTetheredCanvas2D
    v-if="(stageModelRenderer === 'vrm' || stageModelRenderer === 'mmd' || stageModelRenderer === 'spine') && settingsStore.headTetheredCaptionEnabled"
    :scene-ref="stageModelRenderer === 'vrm' ? vrmViewerRef : stageModelRenderer === 'mmd' ? mmdViewerRef : spineViewerRef"
  />
</template>
