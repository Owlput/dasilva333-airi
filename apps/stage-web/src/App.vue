<script setup lang="ts">
import StageTransitions from '@proj-airi/stage-ui/components/layouts/stage-transitions.vue'
import GetNativeAppDialog from '@proj-airi/stage-ui/components/scenarios/dialogs/download/GetNativeAppDialog.vue'
import ToasterRoot from '@proj-airi/stage-ui/components/scenarios/toasters/toaster-root.vue'

import { debug } from '@proj-airi/stage-shared'
import { useChromaticHue } from '@proj-airi/stage-ui/composables/use-chromatic-hue'
import { useDevtoolsLagOverlay } from '@proj-airi/stage-ui/composables/use-devtools-lag-overlay'
import { useSharedAnalyticsStore } from '@proj-airi/stage-ui/stores/analytics'
import { registerSparkIngress } from '@proj-airi/stage-ui/stores/character'
import { useModsServerChannelStore } from '@proj-airi/stage-ui/stores/mods/api/channel-server'
import { useContextBridgeStore } from '@proj-airi/stage-ui/stores/mods/api/context-bridge'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useOnboardingStore } from '@proj-airi/stage-ui/stores/onboarding'
import { useProactivityStore } from '@proj-airi/stage-ui/stores/proactivity'
import { useSettingsGeneral } from '@proj-airi/stage-ui/stores/settings'
import { useSettingsRemoteHost } from '@proj-airi/stage-ui/stores/settings/remote-host'
import { PerformanceOverlay } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch } from 'vue'
import { RouterView } from 'vue-router'
import { toast, Toaster } from 'vue-sonner'

import { useGetAppPopup } from './composables/use-get-app-popup'
import { setLocale } from './modules/i18n'
import { usePWAStore } from './stores/pwa'

// NOTICE: the first-run wizard is gated by `showingSetup` below, and its step tree
// statically reaches RendererStage plus all four renderer packages. Imported eagerly,
// that hoisted the legacy renderer stack into the boot graph; the async boundary keeps
// Onboarding V3 in its own chunk, loaded when the overlay opens.
const OnboardingV3 = defineAsyncComponent(() => import('@proj-airi/stage-ui/components/scenarios/dialogs/onboarding/v3/onboarding-v3.vue'))

usePWAStore()

const { metrics: performanceOverlayMetrics, recording: performanceOverlayRecording, toggleRecording: togglePerformanceOverlayRecording } = useDevtoolsLagOverlay()

const contextBridgeStore = useContextBridgeStore()
// Locale is a document-level setting; bind the narrow store so the deprecated
// `useSettings` aggregate (eleven sub-stores) never constructs here.
const { language } = storeToRefs(useSettingsGeneral())
const onboardingStore = useOnboardingStore()
const serverChannelStore = useModsServerChannelStore()
const { showingSetup } = storeToRefs(onboardingStore)
const cardStore = useAiriCardStore()
const analyticsStore = useSharedAnalyticsStore()
const proactivityStore = useProactivityStore()
const remoteHost = useSettingsRemoteHost()

// A presenter window renders a host's stage and owns no cognition, so the boot
// sequence below must not create one.
const isRemoteClient = computed(() => remoteHost.isRemoteClient)
const { triggerDelayedGetAppPopup } = useGetAppPopup(isRemoteClient)

watch(language, () => {
  // Lazy locale module first, then flip: non-English strings live outside the boot chunk.
  void setLocale(language.value)
})

useChromaticHue()

onMounted(async () => {
  debug('[App] onMounted start')
  if (!isRemoteClient.value)
    proactivityStore.startHeartbeatLoop()

  debug('[App] Initializing Analytics & Card stores...')
  analyticsStore.initialize()
  cardStore.initialize({ persist: !isRemoteClient.value })

  if (onboardingStore.needsOnboarding && !isRemoteClient.value) {
    onboardingStore.showingSetup = true
  }

  // Registered before the channel connects: the SDK drops events with no listener, and
  // the inlet constructs nothing — the orchestrator wakes on the first spark.
  registerSparkIngress(serverChannelStore)

  debug('[App] Initializing Server Channel...')
  await serverChannelStore.initialize({
    possibleEvents: ['ui:configure'],
  }).catch(err => console.error('Failed to initialize Mods Server Channel in App.vue:', err))
  debug('[App] Initializing Context Bridge...')
  await contextBridgeStore.initialize()

  triggerDelayedGetAppPopup()

  debug('[App] onMounted complete')
})

onUnmounted(() => {
  contextBridgeStore.dispose()
  proactivityStore.stopHeartbeatLoop()
})

function handleSetupConfigured() {
  onboardingStore.markSetupCompleted()

  // Presenter gates are boot-time decisions: a window that just became a presenter
  // has to reboot for them to apply.
  if (isRemoteClient.value) {
    window.location.reload()
    return
  }

  setTimeout(triggerDelayedGetAppPopup, 3000)
}

function handleSetupSkipped() {
  onboardingStore.markSetupSkipped()
  setTimeout(triggerDelayedGetAppPopup, 3000)
}
</script>

<template>
  <StageTransitions :z-index="100">
    <RouterView v-slot="{ Component }">
      <component :is="Component" />
    </RouterView>
  </StageTransitions>

  <ToasterRoot @close="id => toast.dismiss(id)">
    <Toaster />
  </ToasterRoot>

  <!-- First Time Setup Dialog -->
  <div
    v-if="showingSetup"
    class="fixed inset-0 z-[9999] overflow-hidden bg-neutral-900/40 backdrop-blur-2xl"
    style="-webkit-backdrop-filter: blur(30px);"
  >
    <OnboardingV3
      @close="handleSetupSkipped"
      @finish="handleSetupConfigured"
    />
  </div>

  <!-- Get Native App Dialog -->
  <GetNativeAppDialog />

  <PerformanceOverlay
    :metrics="performanceOverlayMetrics"
    :recording="performanceOverlayRecording"
    class="fixed bottom-3 left-3 z-50"
    @toggle-recording="togglePerformanceOverlayRecording"
  />
</template>

<style>
/* We need this to properly animate the CSS variable */
@property --chromatic-hue {
  syntax: '<number>';
  initial-value: 0;
  inherits: true;
}

@keyframes hue-anim {
  from {
    --chromatic-hue: 0;
  }
  to {
    --chromatic-hue: 360;
  }
}

.dynamic-hue {
  animation: hue-anim 10s linear infinite;
}
</style>
