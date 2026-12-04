<script setup lang="ts">
import { OnboardingV3, StageTransitions, ToasterRoot } from '@proj-airi/stage-ui/components'
import { useChromaticHue } from '@proj-airi/stage-ui/composables'
import { useSharedAnalyticsStore } from '@proj-airi/stage-ui/stores/analytics'
import { registerSparkIngress } from '@proj-airi/stage-ui/stores/character'
import { useDisplayModelsStore } from '@proj-airi/stage-ui/stores/display-models'
import { useModsServerChannelStore } from '@proj-airi/stage-ui/stores/mods/api/channel-server'
import { useContextBridgeStore } from '@proj-airi/stage-ui/stores/mods/api/context-bridge'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useOnboardingStore } from '@proj-airi/stage-ui/stores/onboarding'
import { useSettingsGeneral, useSettingsStageModel } from '@proj-airi/stage-ui/stores/settings'
import { storeToRefs } from 'pinia'
import { onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterView } from 'vue-router'
import { toast, Toaster } from 'vue-sonner'

const contextBridgeStore = useContextBridgeStore()
const i18n = useI18n()
const displayModelsStore = useDisplayModelsStore()
const settingsStore = useSettingsStageModel()
const { language } = storeToRefs(useSettingsGeneral())
const onboardingStore = useOnboardingStore()
const serverChannelStore = useModsServerChannelStore()
const { showingSetup } = storeToRefs(onboardingStore)
const cardStore = useAiriCardStore()
const analyticsStore = useSharedAnalyticsStore()

watch(language, () => {
  i18n.locale.value = language.value
})

useChromaticHue()

// Initialize first-time setup check when app mounts
onMounted(async () => {
  analyticsStore.initialize()
  cardStore.initialize()

  if (onboardingStore.needsOnboarding) {
    onboardingStore.showingSetup = true
  }

  // Spark inlet only, registered before the channel opens: the orchestrator wakes on
  // the first spark instead of being constructed at boot.
  registerSparkIngress(serverChannelStore)

  if (serverChannelStore.isSupported) {
    await serverChannelStore.initialize({ possibleEvents: ['ui:configure'] }).catch(err => console.error('Failed to initialize Mods Server Channel in App.vue:', err))
  }
  await contextBridgeStore.initialize()

  await displayModelsStore.loadDisplayModelsFromIndexedDB()
  await settingsStore.initializeStageModel()
})

onUnmounted(() => {
  contextBridgeStore.dispose()
})

// Handle first-time setup events
function handleSetupConfigured() {
  onboardingStore.markSetupCompleted()
}

function handleSetupSkipped() {
  onboardingStore.markSetupSkipped()
}
</script>

<template>
  <StageTransitions :z-index="100">
    <RouterView v-slot="{ Component }">
      <KeepAlive :include="['IndexScenePage', 'StageScenePage']">
        <component :is="Component" />
      </KeepAlive>
    </RouterView>
  </StageTransitions>

  <ToasterRoot @close="id => toast.dismiss(id)">
    <Toaster />
  </ToasterRoot>

  <!-- First Time Setup (Onboarding V3) -->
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
