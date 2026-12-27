import type { App } from 'vue'

import ControlStrip from '@proj-airi/stage-ui/components/scenarios/layout/ControlStrip.vue'

import { registerAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'
import { getDefaultControlStripButtons, useSettingsControlStrip } from '@proj-airi/stage-ui/stores/settings/control-strip'
import { createPinia, setActivePinia } from 'pinia'
import { computed, createApp, h, nextTick, ref, shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import '@unocss/reset/tailwind.css'

export interface ControlStripHarness {
  app: App
  root: HTMLDivElement
  controlStripStore: ReturnType<typeof useSettingsControlStrip>
  modelButton: () => HTMLButtonElement
  settle: () => Promise<void>
  dispose: () => void
}

export interface ControlStripActionCapture {
  actions: string[]
  stop: () => void
}

export function captureControlStripActions(): ControlStripActionCapture {
  const actions: string[] = []
  const listener = (event: Event) => actions.push((event as CustomEvent<{ action: string }>).detail.action)
  window.addEventListener('control-strip:action', listener)
  return {
    actions,
    stop: () => window.removeEventListener('control-strip:action', listener),
  }
}

/**
 * Mount the production ControlStrip with one deterministic button and no app shell.
 * The platform boundary is supplied by each suite's `isStageTamagotchi` mock.
 */
export async function mountControlStrip(options: { mode?: 'desktop' | 'mobile' } = {}): Promise<ControlStripHarness> {
  const unregisterAudioRuntime = registerAudioCaptureRuntime({
    useAudioDevice: () => ({
      available: true,
      audioInputs: computed<MediaDeviceInfo[]>(() => []),
      audioOutputs: computed<MediaDeviceInfo[]>(() => []),
      deviceConstraints: computed<MediaStreamConstraints>(() => ({})),
      selectedAudioInput: ref(''),
      selectedAudioInputLabel: computed(() => 'Default Input'),
      selectedAudioOutput: ref(''),
      selectedAudioOutputLabel: computed(() => 'Default Output'),
      stream: shallowRef<MediaStream>(),
      askPermission: async () => {},
      startStream: async () => undefined,
      stopStream: () => {},
    }),
    useAudioRecorder: () => ({
      startRecord: async () => {},
      stopRecord: async () => undefined,
      onStopRecord: () => () => {},
      dispose: async () => {},
      recording: shallowRef<Blob>(),
      isRecording: ref(false),
    }),
  })

  const previousSheets = [...document.adoptedStyleSheets]
  await import('virtual:uno.css')
  const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
  if (!sheetResponse.ok)
    throw new Error(`the dev server did not serve the compiled utility sheet: ${sheetResponse.status}`)
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(await sheetResponse.text())
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]

  const pinia = createPinia()
  setActivePinia(pinia)
  const controlStripStore = useSettingsControlStrip(pinia)
  const modelButton = getDefaultControlStripButtons().find(button => button.id === 'actor-model-rendering')
  if (!modelButton)
    throw new Error('the platform default ControlStrip buttons did not include Model Rendering')
  controlStripStore.buttons = [modelButton]
  controlStripStore.stageEnabled = true
  controlStripStore.modelVisible = true
  controlStripStore.modelRenderingEnabled = true
  controlStripStore.stageDisabled = false
  controlStripStore.collapsed = false
  controlStripStore.orientation = 'vertical'
  controlStripStore.dockedEdge = 'right'

  const root = document.createElement('div')
  root.dataset.controlStripHarness = ''
  root.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:600px;z-index:99999;pointer-events:auto;background:rgb(10 10 10)'
  document.body.append(root)

  const app = createApp({
    render: () => h(ControlStrip, { mode: options.mode ?? 'mobile' }),
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
  })
  app.use(pinia)
  app.use(router)
  app.use(createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: { en: {} },
  }))
  await router.push('/')
  await router.isReady()
  app.mount(root)
  await nextTick()

  return {
    app,
    root,
    controlStripStore,
    modelButton() {
      const button = root.querySelector<HTMLButtonElement>('button[title^="Model Rendering:"]')
      if (!button)
        throw new Error('the ControlStrip did not render the Model Rendering button')
      return button
    },
    async settle() {
      await nextTick()
      await Promise.resolve()
    },
    dispose() {
      app.unmount()
      root.remove()
      document.adoptedStyleSheets = previousSheets
      unregisterAudioRuntime()
    },
  }
}
