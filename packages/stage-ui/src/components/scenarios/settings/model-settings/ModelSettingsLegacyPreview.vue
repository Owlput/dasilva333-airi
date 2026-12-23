<script setup lang="ts">
import { useMmd } from '@proj-airi/stage-ui-mmd/stores'
import { useSpine } from '@proj-airi/stage-ui-spine/stores'
import { useMouse } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'

import LHackerPanel from './live2d-lhack/LHackerPanel.vue'
import HackerPanel from './vrm-vhack/HackerPanel.vue'

import { useIdleAnimations } from '../../../../composables'
import { useAiriCardStore } from '../../../../stores/modules'
import { useSettings } from '../../../../stores/settings'
import { usePositioningStore } from '../../../../stores/settings/positioning'
import { useVHackStore } from '../../../../stores/vhack'

/** The legacy preview: the four format scenes, for a window with no model-driver host (P3-D26). */
const props = defineProps<{
  paused: boolean

  live2dSceneClass?: string | string[]
  vrmSceneClass?: string | string[]
}>()

const Live2DScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-live2d').then(m => m.Live2DScene))
const ThreeScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-three').then(m => m.ThreeScene))
const SpineScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-spine').then(m => m.SpineScene))
const MMDScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-mmd').then(m => m.MMDScene))

const settingsStore = useSettings()
const vhackStore = useVHackStore()
const spineStore = useSpine()
const mmdStore = useMmd()
const positioningStore = usePositioningStore()
const airiCardStore = useAiriCardStore()

const { activeCard } = storeToRefs(airiCardStore)
const { previewExpression } = storeToRefs(mmdStore)
const { premultipliedAlpha: spinePremultipliedAlpha } = storeToRefs(spineStore)
const {
  live2dDisableFocus,
  stageModelSelectedUrl,
  stageModelSelectedFile,
  stageModelSelected,
  stageModelSelectedDisplayModel,
  stageModelRenderer,
  themeColorsHue,
  themeColorsHueDynamic,
  live2dIdleAnimationEnabled,
  live2dAutoBlinkEnabled,
  live2dForceAutoBlinkEnabled,
  live2dShadowEnabled,
  live2dMaxFps,
} = storeToRefs(settingsStore)

const positionCursor = useMouse()
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()
const threeSceneRef = ref<InstanceType<typeof ThreeScene>>()

const computedScale = computed(() => {
  return positioningStore.getPosition(stageModelSelected.value).scale
})

const computedXOffset = computed(() => {
  return positioningStore.getPosition(stageModelSelected.value).x
})

const computedYOffset = computed(() => {
  const y = positioningStore.getPosition(stageModelSelected.value).y
  if (stageModelRenderer.value === 'live2d') {
    return -y
  }
  return y
})

const { resolveActiveIdleAnimations } = useIdleAnimations()

const resolvedIdleAnimations = computed(() => {
  return resolveActiveIdleAnimations(activeCard.value, stageModelSelected.value)
})

function handleScaleChange(newScale: number) {
  const key = stageModelSelected.value
  const current = positioningStore.getPosition(key)
  positioningStore.setPosition(key, { ...current, scale: newScale })
}

function handleOffsetChange(offset: { x: number, y: number }) {
  const key = stageModelSelected.value
  const current = positioningStore.getPosition(key)
  positioningStore.setPosition(key, {
    ...current,
    x: offset.x,
    y: stageModelRenderer.value === 'live2d'
      ? -offset.y
      : offset.y,
  })
}

onMounted(async () => {
  if (!stageModelSelected.value) {
    const cardModelId = activeCard.value?.extensions?.airi?.active_state?.displayModelId
      ?? activeCard.value?.extensions?.airi?.modules?.displayModelId
    if (cardModelId) {
      stageModelSelected.value = cardModelId
    }
  }
  if (!stageModelRenderer.value || !stageModelSelectedDisplayModel.value || !stageModelSelectedUrl.value) {
    await settingsStore.updateStageModel('model-settings mounted')
  }
})

defineExpose({
  /** One frame of the scene on screen: a host holds no driver's canvas, so the scene is asked. */
  captureFrame: async () => {
    if (stageModelRenderer.value === 'live2d')
      return live2dSceneRef.value?.captureFrame() ?? null
    if (stageModelRenderer.value === 'vrm')
      return threeSceneRef.value?.captureFrame() ?? null
    return null
  },
})
</script>

<template>
  <div v-if="stageModelRenderer" class="pointer-events-none absolute bottom-2 left-2 z-20 flex items-center gap-1.5 border border-white/10 rounded-full bg-neutral-900/70 px-2.5 py-1 text-[10px] text-neutral-300 font-semibold tracking-wider uppercase shadow-sm backdrop-blur-md">
    <div class="size-1.5 animate-pulse rounded-full bg-primary-400" />
    <span>{{ stageModelRenderer }}</span>
  </div>

  <template v-if="stageModelRenderer === 'live2d'">
    <div class="absolute inset-0 h-full w-full" :class="[...(props.live2dSceneClass ? (typeof props.live2dSceneClass === 'string' ? [props.live2dSceneClass] : props.live2dSceneClass) : [])]">
      <Live2DScene
        ref="live2dSceneRef"
        :paused="paused"
        :focus-at="{ x: positionCursor.x.value, y: positionCursor.y.value }"
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :model-file="stageModelSelectedFile"
        :disable-focus-at="live2dDisableFocus"
        :scale="computedScale"
        :x-offset="computedXOffset"
        :y-offset="computedYOffset"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        :live2d-idle-animation-enabled="live2dIdleAnimationEnabled"
        :live2d-auto-blink-enabled="live2dAutoBlinkEnabled"
        :live2d-force-auto-blink-enabled="live2dForceAutoBlinkEnabled"
        :live2d-shadow-enabled="live2dShadowEnabled"
        :live2d-max-fps="live2dMaxFps"
        :draggable="true"
        @scale-change="handleScaleChange"
        @offset-change="handleOffsetChange"
      />
    </div>
  </template>

  <template v-if="stageModelRenderer === 'vrm'">
    <div class="absolute inset-0 h-full w-full" :class="[...(props.vrmSceneClass ? (typeof props.vrmSceneClass === 'string' ? [props.vrmSceneClass] : props.vrmSceneClass) : [])]">
      <ThreeScene
        ref="threeSceneRef"
        :paused="paused"
        :model-src="stageModelSelectedUrl"
        :model-identity="stageModelSelected"
        :idle-animations="resolvedIdleAnimations"
        @binary-loaded="vhackStore.setSourceArrayBuffer"
      />
    </div>
  </template>

  <template v-if="stageModelRenderer === 'spine'">
    <div class="absolute inset-0 h-full w-full" :class="[...(props.live2dSceneClass ? (typeof props.live2dSceneClass === 'string' ? [props.live2dSceneClass] : props.live2dSceneClass) : [])]">
      <SpineScene
        :paused="paused"
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :x-offset="computedXOffset"
        :y-offset="computedYOffset"
        :scale="computedScale"
        :premultiplied-alpha="spinePremultipliedAlpha"
        :idle-animations="resolvedIdleAnimations"
      />
    </div>
  </template>

  <template v-if="stageModelRenderer === 'mmd'">
    <div class="absolute inset-0 h-full w-full" :class="[...(props.vrmSceneClass ? (typeof props.vrmSceneClass === 'string' ? [props.vrmSceneClass] : props.vrmSceneClass) : [])]">
      <MMDScene
        :paused="paused"
        :model-src="stageModelSelectedUrl"
        :texture-map="settingsStore.mmdTextureMap"
        :scale="computedScale"
        :position-x="computedXOffset"
        :position-y="computedYOffset"
        :idle-animations="resolvedIdleAnimations"
        interaction-mode="drag"
        :preview-expression="previewExpression || undefined"
        @scale-change="handleScaleChange"
        @offset-change="handleOffsetChange"
      />
    </div>
  </template>

  <HackerPanel v-if="stageModelRenderer === 'vrm'" />
  <LHackerPanel v-if="stageModelRenderer === 'live2d'" />
</template>
