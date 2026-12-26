<script setup lang="ts">
import type { ContractFailure, ModelPromptPublication } from '@proj-airi/stage-renderer-sdk'

import { CueKind, CueSource, ModelDriverPanelHostSurface, RendererMountPurpose, RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { Button, Callout } from '@proj-airi/ui'
import { useMediaQuery } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import MountHost from '../../../scenes/MountHost.vue'
import DriverModelDialog from '../model-drivers/DriverModelDialog.vue'
import DriverPanelHost from '../model-drivers/DriverPanelHost.vue'
import UnavailableModelView from '../model-drivers/UnavailableModelView.vue'

import { useCardAvatarState } from '../../../../libs/model-drivers/avatar-state'
import { readCardBinding } from '../../../../libs/model-drivers/binding'
import { useModelDriverHost } from '../../../../libs/model-drivers/host'
import { reconcileModelPromptForCard } from '../../../../libs/model-drivers/prompt'
import { unavailableReasonForFailure } from '../../../../libs/model-drivers/reason'
import { clearSettingsSidebarContext, setSettingsSidebarContext } from '../../../../libs/settings-sidebar'
import { useAiriCardStore } from '../../../../stores/modules'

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

const { t } = useI18n()

const isStageExpanded = ref(false)

const airiCardStore = useAiriCardStore()
const { activeCard, activeCardId } = storeToRefs(airiCardStore)

/**
 * The driver's picker, mounted by the host dialog that writes the binding — the only picker since the legacy
 * renderer was detached (redesign v24).
 */
const driverHost = useModelDriverHost()
const driverAdapter = computed(() => driverHost?.adapter.value)
const driverPickerOpen = ref(false)
const currentBinding = computed(() => activeCard.value
  ? readCardBinding(activeCard.value).binding
  : undefined)
const promptService = computed(() => driverHost?.prompts.value)

/**
 * AIRI's prompt-conflict surface. The host compares the card's snapshot with the publication it holds; the
 * conflict copy it hands on is the card's, in the same shape a publication has. The driver's own Prompt panel
 * resolves it by publishing the copy the user chooses, at a version above both.
 */
const promptConflict = shallowRef<ModelPromptPublication>()
let reconciledPromptFor: string | undefined
let promptReconcileSerial = 0

async function reconcileActivePrompt(): Promise<void> {
  const service = promptService.value
  const card = activeCard.value
  const cardId = activeCardId.value
  const binding = currentBinding.value
  if (!service || !card || !cardId || !binding) {
    reconciledPromptFor = undefined
    promptConflict.value = undefined
    return
  }

  const identity = [
    cardId,
    binding.driverId,
    binding.modelId,
    binding.profileId,
  ].join('\u0000')
  if (reconciledPromptFor === identity)
    return
  reconciledPromptFor = identity
  const serial = ++promptReconcileSerial

  try {
    const result = await reconcileModelPromptForCard({ service, card })
    const stillCurrent = activeCardId.value === cardId
      && currentBinding.value?.driverId === binding.driverId
      && currentBinding.value?.modelId === binding.modelId
      && currentBinding.value?.profileId === binding.profileId
    if (serial !== promptReconcileSerial || !stillCurrent)
      return
    if (result.card !== card) {
      await airiCardStore.updateCard(cardId, { extensions: result.card.extensions })
      if (serial !== promptReconcileSerial)
        return
    }
    const conflict = result.conflict
      ? {
          modelDriverId: binding.driverId,
          ...result.conflict.card,
          tokens: [...result.conflict.card.tokens],
        }
      : undefined
    promptConflict.value = conflict
    driverAdapter.value?.deliverPromptConflict(binding.driverId, conflict ?? null)
  }
  catch {
    // The card stays usable and the next activation retries; a conflict is not an error state.
  }
}

watch([promptService, activeCard, currentBinding], () => {
  void reconcileActivePrompt()
}, { immediate: true })

watch(promptService, (service, _previous, onCleanup) => {
  if (!service)
    return
  onCleanup(service.onPublication((publication) => {
    const binding = currentBinding.value
    if (!binding
      || publication.modelDriverId !== binding.driverId
      || publication.modelId !== binding.modelId
      || publication.profileId !== binding.profileId) {
      return
    }
    // The driver resolved the conflict by publishing: reconcile the card to the accepted device copy.
    reconciledPromptFor = undefined
    promptReconcileSerial += 1
    void reconcileActivePrompt()
  }))
}, { immediate: true })

/**
 * The switch is the driver host, not the card (P3-D26), and the legacy alternative is detached (v24): every window
 * renders the driver's mount and panels, and a card without a binding gets the §5.6 verdict.
 */
const avatar = useCardAvatarState({
  card: () => activeCard.value,
  adapter: () => driverAdapter.value,
  adapterPending: () => !!driverHost && !driverHost.ready.value,
  legacyRendererAvailable: () => false,
})

/**
 * The driver mount for this card's binding, when the card has one.
 *
 * A settings window needs its own mount: an appearance edit with no preview is a slider that moves nothing.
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

/** The same verdict the stage makes: the driver's status is the precondition, the mount's `LOAD` the rest (P3-D34). */
const previewRenders = computed(() => previewMount.value !== undefined && (avatar.state.value?.renders ?? false))

/**
 * The driver's panels as this page's navigation.
 *
 * Settings → Model is a workspace, and the hub nav (Providers, Models, Stage, …) is not what a user needs while editing
 * one model — the driver's own panels are. So on this page the layout's `<aside>` renders the panel list published here
 * (`libs/settings-sidebar`) and the hub nav returns the moment this page unmounts.
 *
 * The breakpoint is the layout's own (`stage-layouts/src/layouts/settings.vue`): at and above it there *is* an aside;
 * below it there is none, so the selector has to stay in the page or the page has no navigation for its panels at all.
 */
const isWidescreen = useMediaQuery('(min-width: 1024px)')
const panelItems = ref<Array<{ id: string, label: string }>>([])
const activePanelId = ref<string>()

/** The panel frame reports the list once its declarations resolve; the labels are already translated there. */
function onPanels(items: Array<{ id: string, label: string }>) {
  panelItems.value = items
}

function publishPanelSidebar() {
  const mount = previewMount.value
  // Nothing to publish until the declarations resolve, and nothing to publish them into below the breakpoint.
  if (!mount || !isWidescreen.value || panelItems.value.length === 0) {
    clearSettingsSidebarContext()
    return
  }
  setSettingsSidebarContext({
    title: t('settings.pages.models.model-drivers.slot.title'),
    subtitle: t('settings.pages.models.model-drivers.slot.summary', {
      driver: mount.driverId,
      model: mount.model.modelId,
      profile: mount.model.profileId,
    }),
    items: panelItems.value,
    activeId: activePanelId.value,
    // The page owns the selection: the sidebar asks, the frame is told, and the layout never learns what a panel is.
    select: (id) => {
      activePanelId.value = id
    },
  })
}

watch([
  panelItems,
  activePanelId,
  isWidescreen,
  previewMount,
], publishPanelSidebar, { immediate: true })
// A page that leaves with its context still published leaves the next settings page without its hub nav.
onBeforeUnmount(() => clearSettingsSidebarContext())

const previewFailure = ref<string>()

function onPreviewState(state: RendererMountReadinessState) {
  if (state === RendererMountReadinessState.READY_FOR_MODEL || state === RendererMountReadinessState.MODEL_LOADED)
    previewFailure.value = undefined
}

function onPreviewFailure(message: string) {
  previewFailure.value = message
}

/**
 * A refusal is the verdict, not a banner: it replaces the preview with `UnavailableModelView`, which is what the
 * stage would show for the same card. Anything else stays the badge, because it may still be arriving.
 */
function onPreviewError(failure: ContractFailure) {
  onPreviewFailure(failure.message)
  const reason = unavailableReasonForFailure(failure)
  if (reason)
    avatar.reportRefusal(reason)
}

/** The driver id's last namespace segment (`ai.moeru.airi.live2d` → `live2d`), so the badge reads as the format. */
const viewportFormat = computed(() => previewMount.value?.driverId.split('.').pop())

/**
 * The parent page deep-links here (`?action=cloud`, `?action=browse`) to open a model picker: the driver's own
 * dialog, since the legacy selector would offer a `displayModelId` no driver draws (detached, v24).
 */
function openModelSelector(_tab: 'library' | 'explore' | 'cloud' = 'library') {
  driverPickerOpen.value = true
}

defineExpose({
  openModelSelector,
  /**
   * One frame of whatever this page is previewing, for the theme-colour extraction beside it.
   *
   * A bound card is captured through the driver's own `CAPTURE` cue and not by reaching into a renderer: `capture` is
   * a cue kind precisely because a host must not hold a driver's canvas. The legacy preview it used to fall back to
   * is detached (v24), so an unbound page simply has no frame.
   */
  captureFrame: async () => {
    const mount = previewMount.value
    if (!mount)
      return null

    const sent = await mount.adapter.cues.send({
      cues: [
        { kind: CueKind.CAPTURE },
      ],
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
  },
})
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

      <!--
        The driver's own mount, as this page's preview (`ModelSettingsLegacyPreview` detached, v24). `paused` is
        deliberately not passed — this is the one mount that exists to be looked at while its settings are changed.
      -->
      <div v-if="previewMount && previewRenders" class="absolute inset-0">
        <MountHost
          :key="`${previewMount.driverId}/${previewMount.model.modelId}/${previewMount.model.profileId}`"
          :adapter="previewMount.adapter"
          :driver-id="previewMount.driverId"
          :surface="RendererMountSurfaceKind.PREVIEW"
          :purpose="RendererMountPurpose.PREVIEW"
          :character-id="activeCardId"
          :model="previewMount.model"
          @state-change="onPreviewState"
          @load-failed="onPreviewFailure"
          @error="onPreviewError"
        />
        <div
          v-if="previewFailure"
          :class="[
            'absolute inset-x-2 bottom-2 z-30 rounded-lg px-2.5 py-1.5',
            'bg-red-500/15 text-[11px] text-red-200 font-mono backdrop-blur-md',
          ]"
        >
          {{ previewFailure }}
        </div>
      </div>

      <!-- No binding: §5.6 row 3. There is no second renderer behind this page to fall back to. -->
      <div v-else-if="avatar.state.value" class="absolute inset-0 flex items-center justify-center">
        <UnavailableModelView :state="avatar.state.value" @action="driverPickerOpen = true" />
      </div>

      <div v-if="viewportFormat" class="pointer-events-none absolute bottom-2 left-2 z-20 flex items-center gap-1.5 border border-white/10 rounded-full bg-neutral-900/70 px-2.5 py-1 text-[10px] text-neutral-300 font-semibold tracking-wider uppercase shadow-sm backdrop-blur-md">
        <div class="size-1.5 animate-pulse rounded-full bg-primary-400" />
        <span>{{ viewportFormat }}</span>
      </div>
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
      <!-- The legacy controls column is detached (v24): the slot's driver content below is the whole column. -->
      <div v-if="driverAdapter" :class="['flex w-full gap-2']">
        <Button variant="secondary" class="flex-1" @click="driverPickerOpen = true">
          {{ previewMount ? t('settings.pages.models.model-drivers.action.change-model') : t('settings.pages.models.model-drivers.action.choose-model') }}
        </Button>
        <!--
            Theme extraction is AIRI's, not the driver's: the palette tints this app's accent, and the driver has no
            notion of a theme. So it sits in the host chrome beside the slot, and captures through `CAPTURE`.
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
        @bound="avatar.refresh()"
      />

      <!--
          The slot. A card bound to a driver model gets the driver's own panels and nothing else: the model's settings
          are the driver's to define, the same way its mount is the driver's to draw (P2-D18, P3-D15).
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

        <Callout
          v-if="promptConflict"
          theme="orange"
          :label="t('settings.pages.models.model-drivers.panel.prompt-conflict')"
        />

        <DriverPanelHost
          v-model:panel-id="activePanelId"
          :adapter="previewMount.adapter"
          :driver-id="previewMount.driverId"
          :model-id="previewMount.model.modelId"
          :profile-id="previewMount.model.profileId"
          :surface="RendererMountSurfaceKind.PREVIEW"
          :host-surface="ModelDriverPanelHostSurface.SETTINGS"
          :readiness="RendererMountReadinessState.UNMOUNTED"
          :show-selector="!isWidescreen"
          @panels="onPanels"
        />
      </div>
    </div>
  </div>
</template>
