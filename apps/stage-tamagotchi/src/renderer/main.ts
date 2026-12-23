import type { Plugin } from 'vue'
import type { RouteRecordRaw } from 'vue-router'

import Tres from '@tresjs/core'

import { autoAnimatePlugin } from '@formkit/auto-animate/vue'
import { startMultimodalRuntimeHost } from '@proj-airi/multimodal-sdk/plugin-host'
import {
  createLocalPlatformInspectorBridge,
  usePlatformInspectorStore,
} from '@proj-airi/platform/inspector'
import { createInferenceHost } from '@proj-airi/stage-ui/libs/inference'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia } from 'pinia'
import { setupLayouts } from 'virtual:generated-layouts'
import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { routes } from 'vue-router/auto-routes'

import App from './App.vue'

import { TAMAGOTCHI_MULTIMODAL_RUNTIME_RECORDS } from './libs/multimodal-plugin-records'
import { startRendererPlatformHost } from './libs/platform-host'
import { setupRendererPluginHost } from './libs/plugin-host'
import { i18n } from './modules/i18n'

import '@unocss/reset/tailwind.css'
import 'splitpanes/dist/splitpanes.css'
import 'vue-sonner/style.css'
import './styles/main.css'
import 'uno.css'
// Fonts
import '@proj-airi/font-cjkfonts-allseto/index.css'
import '@proj-airi/font-xiaolai/index.css'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/jura'
import '@fontsource-variable/quicksand'
import '@fontsource-variable/urbanist'
import '@fontsource-variable/comfortaa'
import '@fontsource/dm-mono'
import '@fontsource/dm-serif-display'
import '@fontsource/gugi'
import '@fontsource/kiwi-maru'
import '@fontsource/m-plus-rounded-1c'
import '@fontsource/sniglet'

// Handover plan P1: the first-party provider plugins are records on the renderer's own
// plugin platform. The build-time glob was the discovery seam; the platform is now — and
// the lazy promise holds: setup discovers, and module bytes load when a surface first
// asks for the catalogue or an engine, through the acquisition seams.
const inferenceHost = createInferenceHost()

const pinia = createPinia()

const router = createRouter({
  history: createWebHashHistory(),
  // TODO: vite-plugin-vue-layouts is long deprecated, replace with another layout solution
  routes: setupLayouts(routes as RouteRecordRaw[]),
})

// Ground rule: a settings window must never fall through to the Control Strip
// ('/') when backing out of its root. Declared via route meta so individual
// layouts don't string-match `route.path === '/settings'`.
router.beforeEach((to, from) => {
  if (to.path === '/modules/artistry')
    return '/settings/modules/artistry'
  if (from.meta?.rootOfSettings && to.path === '/')
    return false
})

const app = createApp(App)
  .use(MotionPlugin)
  // TODO: Fix autoAnimatePlugin type error
  .use(autoAnimatePlugin as unknown as Plugin)
  .use(router)
  .use(pinia)
  .use(i18n)
  .use(Tres)

Promise.all([
  setupRendererPluginHost(inferenceHost),
  startMultimodalRuntimeHost({ entries: TAMAGOTCHI_MULTIMODAL_RUNTIME_RECORDS }),
  startRendererPlatformHost()
    .then((instance) => {
      if (instance)
        usePlatformInspectorStore(pinia).setBridge(createLocalPlatformInspectorBridge(instance))
    })
    .catch((error) => {
      // The platform is an inspectable composition layer, not a boot gate for the shell.
      console.error('[main] renderer platform failed to start', error)
    }),
])
  .catch((error) => {
    // NOTICE: a failed platform must not blank the window. The shell and every
    // non-provider surface still work; the catalogue reports itself missing rather
    // than pretending (§5.4's user-awareness rule, applied to the app itself).
    console.error('[main] renderer plugin platform failed to start', error)
  })
  .finally(() => {
    // Mount only after discovery: surfaces read the registry from the first render,
    // and the acquisition seams keep the byte pulls on demand.
    app.mount('#app')
  })
