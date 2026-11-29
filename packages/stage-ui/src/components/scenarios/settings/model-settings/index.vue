<script setup lang="ts">
import type { DisplayModel } from '../../../../stores/display-models'

import { CueKind, CueSource, ModelDriverPanelHostSurface, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { useMmd } from '@proj-airi/stage-ui-mmd/stores'
import { useSpine } from '@proj-airi/stage-ui-spine/stores'
import { Button, Callout } from '@proj-airi/ui'
import { useLocalStorage, useMouse } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import MountHost from '../../../scenes/MountHost.vue'
import DriverModelDialog from '../model-drivers/DriverModelDialog.vue'
import DriverPanelHost from '../model-drivers/DriverPanelHost.vue'

import { useIdleAnimations } from '../../../../composables'
import { readCardBinding } from '../../../../libs/model-drivers/binding'
import { useModelDriverHost } from '../../../../libs/model-drivers/host'
import { useAiriCardStore } from '../../../../stores/modules'
import { useSettings } from '../../../../stores/settings'
import { usePositioningStore } from '../../../../stores/settings/positioning'
import { useVHackStore } from '../../../../stores/vhack'
import { ModelAssignmentModal } from '../../dialogs/model-assignment'
import { ModelSelectorDialog } from '../../dialogs/model-selector'

const props = defineProps<{
  palette: string[]
  settingsClass?: string | string[]

  live2dSceneClass?: string | string[]
  vrmSceneClass?: string | string[]
  initialTab?: 'library' | 'explore' | 'cloud'
}>()
defineEmits<{
  (e: 'extractColorsFromModel'): void
}>()
const Live2DScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-live2d').then(m => m.Live2DScene))
const ThreeScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-three').then(m => m.ThreeScene))
const SpineScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-spine').then(m => m.SpineScene))
const MMDScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-mmd').then(m => m.MMDScene))

const Live2D = defineAsyncComponent(() => import('./live2d.vue'))
const VRM = defineAsyncComponent(() => import('./vrm.vue'))
const Spine = defineAsyncComponent(() => import('./spine.vue'))
const MMD = defineAsyncComponent(() => import('./mmd.vue'))

const HackerPanel = defineAsyncComponent(() => import('./vrm-vhack/HackerPanel.vue'))
const LHackerPanel = defineAsyncComponent(() => import('./live2d-lhack/LHackerPanel.vue'))

const router = useRouter()
const { t } = useI18n()
const modelSelectorOpen = ref(false)
const modelSelectorTab = ref<'library' | 'explore' | 'cloud'>(props.initialTab || 'library')

function openModelSelector(tab: 'library' | 'explore' | 'cloud' = 'library') {
  if (tab === 'explore') {
    router.push('/settings/models/explore')
    return
  }
  modelSelectorTab.value = tab
  modelSelectorOpen.value = true
}
const modelAssignmentOpen = ref(false)
const positionCursor = useMouse()
const settingsStore = useSettings()
const vhackStore = useVHackStore()
const spineStore = useSpine()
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
const { premultipliedAlpha: spinePremultipliedAlpha } = storeToRefs(spineStore)

const positioningStore = usePositioningStore()
const mmdStore = useMmd()
const { previewExpression } = storeToRefs(mmdStore)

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

const airiCardStore = useAiriCardStore()
const { activeCard, activeCardId } = storeToRefs(airiCardStore)

/**
 * The new path's entry point in settings: the driver's own picker, mounted by the host dialog that writes the
 * binding. Hidden in a window with no adapter (web, pocket), where no driver can run yet — the legacy controls above
 * are the only model choice that window can offer.
 */
const driverHost = useModelDriverHost()
const driverAdapter = computed(() => driverHost?.adapter.value)
const driverPickerOpen = ref(false)
const currentBinding = computed(() => activeCard.value ? readCardBinding(activeCard.value).binding : undefined)

/**
 * The driver mount for this card's binding, when the card has one.
 *
 * This page is where the two paths finally look different. A card bound to a driver model renders **the driver's own
 * mount** as the preview and **the driver's own panels** as its settings; a card on the legacy `modules.displayModelId`
 * keeps the legacy scene and its per-format panel. They are exclusive, for the same reason the stage's two branches
 * are: a card holds both fields during the reversal window, and drawing both would be two avatars (P3-D18).
 *
 * A settings window still needs a mount of its own — an appearance edit with no preview is a slider that moves nothing
 * (the "authoring is blind" gap). `MountHost` gives this window a `preview` mount, which is what the panels' writes
 * land in and what `captureFrame` addresses.
 */
const previewMount = computed(() => {
  const adapter = driverAdapter.value
  const binding = currentBinding.value
  if (!adapter || !binding)
    return undefined
  return {
    adapter,
    driverId: binding.driverId,
    model: { modelId: binding.modelId, profileId: binding.profileId },
  }
})

/**
 * What the viewport's badge says: the driver id's last namespace segment for a bound card (`ai.moeru.airi.live2d` →
 * `live2d`), so the badge reads the same way it did when the value was the legacy renderer's name.
 */
const viewportFormat = computed(() => {
  const driverId = previewMount.value?.driverId
  return driverId ? driverId.split('.').pop() ?? driverId : stageModelRenderer.value
})

const { resolveActiveIdleAnimations } = useIdleAnimations()

const resolvedIdleAnimations = computed(() => {
  return resolveActiveIdleAnimations(activeCard.value, stageModelSelected.value)
})

const currentSelectedDisplayModel = computed<DisplayModel | undefined>(() => stageModelSelectedDisplayModel.value)

const modelSupportCalloutDismissed = useLocalStorage('airi-model-support-callout-dismissed', false)

const live2dRef = ref<any>()
const threeSceneRef = ref<any>()
const isStageExpanded = ref(false)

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
  openModelSelector,
  /**
   * One frame of whatever this page is previewing, for the theme-colour extraction beside it.
   *
   * A bound card is captured through the driver's own `CAPTURE` cue and not by reaching into a renderer: `capture` is
   * a cue kind precisely because a host must not hold a driver's canvas. The legacy branches keep their refs.
   */
  captureFrame: async () => {
    const mount = previewMount.value
    if (mount) {
      const sent = await mount.adapter.cues.send({
        cues: [{ kind: CueKind.CAPTURE }],
        source: CueSource.USER,
        override: true,
        // Addressed to this window's preview mount: another window's stage must not be the one that answers.
        target: {
          modelDriverId: mount.driverId,
          surface: RendererMountSurfaceKind.PREVIEW,
          purpose: RendererMountPurpose.PREVIEW,
        },
      })
      if (!sent.ok)
        return null

      const settled = await sent.value.settled
      if (!settled.ok)
        return null

      const captured = settled.value.results.find(result => result.status === 'resolved' && result.value.kind === CueKind.CAPTURE)
      if (!captured || captured.status !== 'resolved' || captured.value.kind !== CueKind.CAPTURE)
        return null
      return new Blob([captured.value.data], { type: captured.value.mime })
    }

    if (stageModelRenderer.value === 'live2d') {
      return (live2dRef.value as any)?.captureFrame()
    }
    else if (stageModelRenderer.value === 'vrm') {
      return threeSceneRef.value?.captureFrame()
    }
    return null
  },
})

async function handleModelPick(selectedModel: DisplayModel | undefined) {
  stageModelSelected.value = selectedModel?.id ?? ''
  await settingsStore.updateStageModel()
}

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
    y: stageModelRenderer.value === 'live2d' ? -offset.y : offset.y,
  })
}
</script>

<template>
  <div class="relative h-full w-full flex flex-col gap-3 overflow-hidden md:flex-row">
    <!-- Stage Viewport Container -->
    <!-- In Portrait (< md): Dedicated top viewport (split or expanded) -->
    <!-- In Landscape (>= md): Full right canvas area -->
    <div
      :class="[
        'order-1 md:order-2 relative overflow-hidden transition-all duration-300 ease-in-out',
        // Mobile / Portrait split view classes
        'w-full md:w-auto md:flex-1 md:h-full',
        isStageExpanded
          ? 'h-[76dvh]'
          : 'h-[36dvh] sm:h-[42dvh] md:h-full',
        'rounded-2xl md:rounded-none border md:border-none border-neutral-200/60 dark:border-neutral-800/60 bg-neutral-100/40 dark:bg-neutral-900/30 shadow-inner md:shadow-none shrink-0',
      ]"
    >
      <!-- Floating Stage HUD for Mobile / Portrait -->
      <div class="absolute right-2 top-2 z-20 flex items-center gap-1.5 md:hidden">
        <button
          type="button"
          :class="[
            'flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg backdrop-blur-md transition shadow-sm select-none cursor-pointer',
            isStageExpanded
              ? 'bg-primary-500 text-white shadow-primary-500/30'
              : 'bg-neutral-900/70 text-neutral-200 hover:bg-neutral-900/90 border border-white/10',
          ]"
          @click="isStageExpanded = !isStageExpanded"
        >
          <div :class="isStageExpanded ? 'i-solar:minimize-square-minimalistic-bold' : 'i-solar:maximize-square-minimalistic-bold'" class="text-sm" />
          <span>{{ isStageExpanded ? 'Split' : 'Expand' }}</span>
        </button>
      </div>

      <!-- Format Badge -->
      <div class="pointer-events-none absolute bottom-2 left-2 z-20 flex items-center gap-1.5 border border-white/10 rounded-full bg-neutral-900/70 px-2.5 py-1 text-[10px] text-neutral-300 font-semibold tracking-wider uppercase shadow-sm backdrop-blur-md">
        <div class="size-1.5 animate-pulse rounded-full bg-primary-400" />
        <span>{{ viewportFormat }}</span>
      </div>

      <!--
        The driver's own mount, as this page's preview.

        Bound card only, and exclusive with the legacy branches below: the same verdict the stage makes, so what a user
        edits here is what the stage will draw. `paused` is deliberately not passed — this is the one mount that exists
        to be looked at while its settings are being changed.
      -->
      <MountHost
        v-if="previewMount"
        :key="`${previewMount.driverId}/${previewMount.model.modelId}/${previewMount.model.profileId}`"
        :adapter="previewMount.adapter"
        :driver-id="previewMount.driverId"
        :surface="RendererMountSurfaceKind.PREVIEW"
        :purpose="RendererMountPurpose.PREVIEW"
        :character-id="activeCardId"
        :model="previewMount.model"
      />

      <!--
        The legacy branches. Each is guarded by `!previewMount` as well as by the renderer, so the two paths are
        exclusive without nesting: a bound card's avatar is the driver's to draw, and a second one behind it would be
        the "drawn twice" bug the stage's own branch avoids (P3-D18).
      -->

      <!-- Live2D component for 2D stage view -->
      <template v-if="!previewMount && stageModelRenderer === 'live2d'">
        <div class="absolute inset-0 h-full w-full" :class="[...(props.live2dSceneClass ? (typeof props.live2dSceneClass === 'string' ? [props.live2dSceneClass] : props.live2dSceneClass) : [])]">
          <Live2DScene
            :paused="modelSelectorOpen"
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

      <!-- VRM component for 3D stage view -->
      <template v-if="!previewMount && stageModelRenderer === 'vrm'">
        <div class="absolute inset-0 h-full w-full" :class="[...(props.vrmSceneClass ? (typeof props.vrmSceneClass === 'string' ? [props.vrmSceneClass] : props.vrmSceneClass) : [])]">
          <ThreeScene
            ref="threeSceneRef"
            :paused="modelSelectorOpen"
            :model-src="stageModelSelectedUrl"
            :model-identity="stageModelSelected"
            :idle-animations="resolvedIdleAnimations"
            @binary-loaded="vhackStore.setSourceArrayBuffer"
          />
        </div>
      </template>

      <!-- Spine component for 2D stage view -->
      <template v-if="!previewMount && stageModelRenderer === 'spine'">
        <div class="absolute inset-0 h-full w-full" :class="[...(props.live2dSceneClass ? (typeof props.live2dSceneClass === 'string' ? [props.live2dSceneClass] : props.live2dSceneClass) : [])]">
          <SpineScene
            :paused="modelSelectorOpen"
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

      <!-- MMD component for 3D stage view -->
      <template v-if="!previewMount && stageModelRenderer === 'mmd'">
        <div class="absolute inset-0 h-full w-full" :class="[...(props.vrmSceneClass ? (typeof props.vrmSceneClass === 'string' ? [props.vrmSceneClass] : props.vrmSceneClass) : [])]">
          <MMDScene
            :paused="modelSelectorOpen"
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
    </div>

    <!-- Controls Container -->
    <!-- In Portrait (< md): Scrollable bottom sheet -->
    <!-- In Landscape (>= md): Fixed width left column -->
    <div
      :class="[
        'order-2 md:order-1 flex flex-col gap-2 z-10 overflow-y-auto p-1',
        'w-full md:w-[380px] lg:w-[420px] xl:w-[440px] md:shrink-0',
        isStageExpanded ? 'hidden md:flex' : 'flex-1 min-h-0',
        ...(props.settingsClass
          ? (typeof props.settingsClass === 'string' ? [props.settingsClass] : props.settingsClass)
          : []),
      ]"
    >
      <div v-if="!previewMount && !modelSupportCalloutDismissed" class="relative">
        <Callout label="We support both 2D and 3D models">
          <p>
            Click <button type="button" class="cursor-pointer font-semibold underline hover:text-primary-600 dark:hover:text-primary-300" @click="openModelSelector('library')">
              Select Model
            </button> to import models into your catalog. We support <strong>Live2D</strong> (Cubism 3.0 to 5.0 <code>.zip</code>), <strong>MMD</strong> (PMX files in <code>.zip</code>), <strong>Spine</strong> (3.8 to 4.2 <code>.zip</code>), and <strong>VRM</strong> (both 0.x and 1.x <code>.vrm</code>).
          </p>
          <p>
            Custom animation uploads are also supported for VRM and MMD via <code>.vrma</code> and <code>.vmd</code> motion files. Check out <button type="button" class="cursor-pointer font-semibold underline hover:text-primary-600 dark:hover:text-primary-300" @click="router.push('/settings/models/explore')">
              Discover Avatars
            </button> to discover and download new community models!
          </p>
        </Callout>
        <div
          class="absolute right-2 top-2 cursor-pointer text-neutral-500 transition hover:text-neutral-700"
          i-solar:eye-closed-bold-duotone
          @click="modelSupportCalloutDismissed = true"
        />
      </div>

      <!--
        The legacy path's own controls. Hidden for a bound card: `Select Model` chooses a `displayModelId` the stage would
        not draw while the binding stands, and offering it would be a control that does nothing (P3-D18).
      -->
      <div v-if="!previewMount" :class="['flex w-full gap-2']">
        <ModelSelectorDialog v-model:show="modelSelectorOpen" :selected-model="currentSelectedDisplayModel" :initial-tab="modelSelectorTab" @pick="handleModelPick">
          <Button variant="secondary" class="flex-1">
            Select Model
          </Button>
        </ModelSelectorDialog>
        <ModelAssignmentModal
          v-model:show="modelAssignmentOpen"
          :selected-model="currentSelectedDisplayModel"
          :model-id="stageModelSelected"
        >
          <Button
            variant="secondary"
            class="flex-1"
            :disabled="!activeCardId"
          >
            Apply to Character...
          </Button>
        </ModelAssignmentModal>
      </div>

      <div v-if="driverAdapter" :class="['flex w-full gap-2']">
        <Button variant="secondary" class="flex-1" @click="driverPickerOpen = true">
          {{ previewMount ? t('settings.pages.models.model-drivers.action.change-model') : t('settings.pages.models.model-drivers.action.choose-model') }}
        </Button>
        <!--
          Theme extraction is AIRI's, not the driver's: the palette tints this app's accent, and the driver has no notion
          of a theme. So it sits in the host chrome beside the slot, and captures through the driver's `CAPTURE` cue.
        -->
        <Button v-if="previewMount" variant="secondary" class="flex-1" @click="$emit('extractColorsFromModel')">
          {{ t('settings.pages.models.model-drivers.action.extract-colors') }}
        </Button>
      </div>

      <DriverModelDialog
        v-if="driverAdapter"
        v-model:open="driverPickerOpen"
        :adapter="driverAdapter"
        :character-id="activeCardId"
        :current-model-id="currentBinding?.modelId"
        :current-profile-id="currentBinding?.profileId"
      />

      <!--
        The slot. A card bound to a driver model gets the driver's own panels and nothing else: the model's settings are
        the driver's to define, the same way its mount is the driver's to draw. The host supplies the chrome and the
        window's `services`; the driver supplies every body (P2-D18, P3-D15).
      -->
      <div v-if="previewMount" class="flex flex-col gap-2">
        <div class="flex flex-col gap-0.5 px-1">
          <span class="text-[10px] text-neutral-400 font-bold tracking-widest uppercase">
            {{ t('settings.pages.models.model-drivers.slot.title') }}
          </span>
          <span class="text-xs text-neutral-500 font-mono">
            {{ t('settings.pages.models.model-drivers.slot.summary', {
              driver: previewMount.driverId,
              model: previewMount.model.modelId,
              profile: previewMount.model.profileId,
            }) }}
          </span>
        </div>

        <DriverPanelHost
          :adapter="previewMount.adapter"
          :driver-id="previewMount.driverId"
          :model-id="previewMount.model.modelId"
          :profile-id="previewMount.model.profileId"
          :surface="RendererMountSurfaceKind.PREVIEW"
          :host-surface="ModelDriverPanelHostSurface.SETTINGS"
          :readiness="RendererMountReadinessState.UNMOUNTED"
        />
      </div>

      <!--
        The legacy per-format panel, which is now exactly what it says: the panel for a renderer AIRI still draws itself.
        A driver-owned model never reaches it, because the driver's panels are its settings UI.
      -->
      <Live2D
        v-if="!previewMount && stageModelRenderer === 'live2d'"
        ref="live2dRef"
        :palette="palette"
        :model-id="stageModelSelected"
        @extract-colors-from-model="$emit('extractColorsFromModel')"
      />
      <VRM
        v-if="!previewMount && stageModelRenderer === 'vrm'"
        :palette="palette"
        :model-id="stageModelSelected"
        @extract-colors-from-model="$emit('extractColorsFromModel')"
      />
      <Spine
        v-if="!previewMount && stageModelRenderer === 'spine'"
        :palette="palette"
        :model-id="stageModelSelected"
        @extract-colors-from-model="$emit('extractColorsFromModel')"
      />
      <MMD
        v-if="!previewMount && stageModelRenderer === 'mmd'"
        :palette="palette"
        :model-id="stageModelSelected"
        @extract-colors-from-model="$emit('extractColorsFromModel')"
      />
    </div>

    <!-- The legacy inspectors read a renderer AIRI drew itself; a driver's model has no such instance to inspect. -->
    <HackerPanel v-if="!previewMount && stageModelRenderer === 'vrm'" />
    <LHackerPanel v-if="!previewMount && stageModelRenderer === 'live2d'" />
  </div>
</template>
