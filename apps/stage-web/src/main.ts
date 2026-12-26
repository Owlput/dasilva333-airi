import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import type { HostPromptService } from '@proj-airi/stage-renderer-sdk/host'
import type { Router, RouteRecordRaw } from 'vue-router'

import NProgress from 'nprogress'

import { autoAnimatePlugin } from '@formkit/auto-animate/vue'
import { startMultimodalRuntimeHost } from '@proj-airi/multimodal-sdk/plugin-host'
import {
  createLocalPlatformInspectorBridge,
  usePlatformInspectorStore,
} from '@proj-airi/platform/inspector'
import { debug, isEnvTruthy, setupWebCorsProxy } from '@proj-airi/stage-shared'
import { createInferenceHost } from '@proj-airi/stage-ui/libs/inference'
import { modelDriverHostKey } from '@proj-airi/stage-ui/libs/model-drivers/host'
import { readActiveCardDriverId } from '@proj-airi/stage-ui/libs/model-drivers/startup-driver'
import { useCharacterOrchestratorStore } from '@proj-airi/stage-ui/stores/character'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useConsciousnessStore } from '@proj-airi/stage-ui/stores/modules/consciousness'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { useOnboardingStore } from '@proj-airi/stage-ui/stores/onboarding'
import { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import { useSettings } from '@proj-airi/stage-ui/stores/settings'
import { useSettingsStageModel } from '@proj-airi/stage-ui/stores/settings/stage-model'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia } from 'pinia'
import { setupLayouts } from 'virtual:generated-layouts'
import { createApp, shallowRef } from 'vue'
import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import { routes } from 'vue-router/auto-routes'

import App from './App.vue'

import { startWebModelDriverHost } from './libs/model-drivers/host'
import { startWebPlatformHost } from './libs/platform-host'
import { startServedPluginHost } from './libs/plugin-host'
import { attachPluginInspectorBridge } from './libs/plugin-inspector-bridge'
import { createBundledRuntimePluginSource } from './libs/runtime-plugin-source'
import { publishDebugBridge } from './modules/debug-bridge'
import { i18n } from './modules/i18n'

import '@proj-airi/font-cjkfonts-allseto/index.css'
import '@proj-airi/font-xiaolai/index.css'
import '@unocss/reset/tailwind.css'
import 'splitpanes/dist/splitpanes.css'
import 'vue-sonner/style.css'
import './styles/main.css'
import 'uno.css'

// Runtime getters are synchronous; load the plugin-SDK-discovered providers before boot.
// eslint-disable-next-line antfu/no-top-level-await
await startMultimodalRuntimeHost({ sources: [createBundledRuntimePluginSource()], target: 'web' })

// Provider packages arrive through the plugin platform (handover §6.2.3), like
// desktop: `startServedPluginHost` registers bundled records and the served
// `/api/plugins` tree. Engines and catalogues load on demand. The model-driver
// host shares the platform; its loopback service and adapter compose on start.
const inferenceHost = createInferenceHost()

/** The window's host refs, filled after boot; the injection value every host surface reads. */
const modelDriverHost = {
  adapter: shallowRef<ModelDriverAdapter | undefined>(undefined),
  prompts: shallowRef<HostPromptService | undefined>(undefined),
  ready: shallowRef(false),
}

// Install transparent Web CORS reverse-proxy interceptor for web clients
setupWebCorsProxy()

const pinia = createPinia()

void startWebPlatformHost()
  .then(instance => usePlatformInspectorStore(pinia).setBridge(createLocalPlatformInspectorBridge(instance)))
  .catch((error: unknown) => console.warn('[platform] web instance unavailable', {
    error: String(error),
  }))

// Served disk plugins (handover plan §9 P5): apps/server's `/api/plugins` tree,
// hosted through the same providers hook as the bundled packages above. Never
// blocks boot — an absent server is an empty tree (§7.2), not an error.
let loadDeferredDrivers: (() => Promise<void>) | undefined

void readActiveCardDriverId()
  .catch((error: unknown) => {
    console.warn('[plugins] active card driver lookup failed', { error: String(error) })
    return undefined
  })
  .then(startupDriverId => startServedPluginHost(inferenceHost, { startupDriverId }))
  // The shared plugin surfaces (`/settings/modules/plugins`, `/devtools/plugin-host`)
  // read one inspector store: desktop feeds it over IPC (renderer `App.vue`), web
  // feeds it the served platform directly (rosetta §16).
  .then(async (lane) => {
    loadDeferredDrivers = lane.loadDeferredDrivers
    attachPluginInspectorBridge(lane.platform, lane.inspector, pinia)
    const host = await startWebModelDriverHost(lane)
    if (host) {
      modelDriverHost.adapter.value = host.adapter
      modelDriverHost.prompts.value = host.prompts
    }
  })
  .catch((error: unknown) => console.warn('[plugins] served lane unavailable', {
    error: String(error),
  }))
  .finally(() => {
    modelDriverHost.ready.value = true
    void loadDeferredDrivers?.()
  })

// TODO: vite-plugin-vue-layouts is long deprecated, replace with another layout solution
const routeRecords = setupLayouts(routes as RouteRecordRaw[])

let router: Router
if (isEnvTruthy(import.meta.env.VITE_APP_TARGET_HUGGINGFACE_SPACE)) {
  router = createRouter({
    routes: routeRecords,
    history: createWebHashHistory(),
  })
}
else {
  router = createRouter({
    routes: routeRecords,
    history: createWebHistory(import.meta.env.BASE_URL),
  })
}

// Handle GitHub Pages SPA redirect fallback
const redirectParam = new URLSearchParams(window.location.search).get('redirect')
if (redirectParam) {
  const cleanUrl = new URL(window.location.href)
  cleanUrl.searchParams.delete('redirect')
  window.history.replaceState(null, '', cleanUrl.pathname + (cleanUrl.search ? cleanUrl.search : '') + cleanUrl.hash)
  router.replace(redirectParam)
}

router.beforeEach((to, from) => {
  if (to.path === '/modules/artistry')
    return '/settings/modules/artistry'
  if (to.path !== from.path)
    NProgress.start()
})

router.afterEach(() => {
  NProgress.done()
})

// Expose stores for live debugging. Registered before mount and constructs
// nothing: each handle is a getter, so a store loads when the console reads it —
// the same contract as `window.airi.chat`, which the chat session store
// publishes from its own setup.
try {
  publishDebugBridge(pinia, {
    providers: p => useProvidersStore(p),
    consciousness: p => useConsciousnessStore(p),
    speech: p => useSpeechStore(p),
    cards: p => useAiriCardStore(p),
    stageModel: p => useSettingsStageModel(p),
    settings: p => useSettings(p),
    onboarding: p => useOnboardingStore(p),
    orchestrator: p => useCharacterOrchestratorStore(p),
  })
  debug('--- [AIRI DEBUG] Store bridge active: window.airi is ready ---')
}
catch (e) {
  console.error('--- [AIRI DEBUG] Failed to initialize store bridge ---', e)
}

const app = createApp(App)
// The driver-host key, provided at the app root (the mirror of desktop's `App.vue`
// `provideModelDriverHost`): every page below the router-view — stage, settings → Model,
// devtools — reads the same window host. The refs fill when the boot above resolves.
app.provide(modelDriverHostKey, modelDriverHost)
app
  .use(MotionPlugin)
  .use(autoAnimatePlugin)
  .use(router)
  .use(pinia)
  .use(i18n)
  .mount('#app')

if (import.meta.env.DEV && !import.meta.env.SSR) {
  function captureEvents(el: HTMLElement) {
    // Force `pointer-events: auto` as DismissableLayer in Reka UI adds
    // `pointer-events: none` to document body.
    el.style.pointerEvents = 'auto'

    // We need to capture events inside elements like devtools to prevent them
    // from leaking to other layers (like DismissableLayer in Reka UI).
    //
    // See: https://github.com/unovue/reka-ui/blob/14866201d179b8bae3c8b4346a1ca8eff1c5eaa4/packages/radix-vue/src/DismissableLayer/DismissableLayer.vue#L186-L188
    el.addEventListener('focus', e => e.stopPropagation(), { capture: true })
    el.addEventListener('blur', e => e.stopPropagation(), { capture: true })
    el.addEventListener('pointerdown', e => e.stopPropagation(), { capture: true })
  }

  const observer = new MutationObserver((mutationsList, observer) => {
    for (const mutation of mutationsList) {
      if (mutation.type === 'childList') {
        const devtoolsContainer = document.getElementById('__vue-devtools-container__')

        if (devtoolsContainer) {
          captureEvents(devtoolsContainer)
          observer.disconnect()
        }
      }
    }
  })

  observer.observe(document.body, { childList: true, subtree: true })

  setTimeout(() => observer.disconnect(), 15 * 1000)
}
