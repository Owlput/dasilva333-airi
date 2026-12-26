/**
 * A single-file runtime form of the real Live2D driver.
 *
 * The shipped entries are TypeScript source behind the app's static loader table. This
 * entry bundles the real manager, provider, import entry, mount and panels with a
 * private Vue runtime and exposes the UI as custom elements, matching the VRM lane.
 */
import type { EntrypointRequest } from '@proj-airi/stage-renderer-sdk'
import type { App, Component } from 'vue'

import { defineCustomElement } from 'vue'
import { createI18n, I18nInjectionKey } from 'vue-i18n'

import live2dLocales from '../../../model-driver-live2d/src/locales'
import Live2DMount from '../../../model-driver-live2d/src/mount/Live2DMount.vue'
import Live2DAppearancePanel from '../../../model-driver-live2d/src/panels/Live2DAppearancePanel.vue'
import Live2DCapabilitiesPanel from '../../../model-driver-live2d/src/panels/Live2DCapabilitiesPanel.vue'
import Live2DDevtoolsPanel from '../../../model-driver-live2d/src/panels/Live2DDevtoolsPanel.vue'
import Live2DHackPanel from '../../../model-driver-live2d/src/panels/Live2DHackPanel.vue'
import Live2DMotionPanel from '../../../model-driver-live2d/src/panels/Live2DMotionPanel.vue'
import Live2DParametersPanel from '../../../model-driver-live2d/src/panels/Live2DParametersPanel.vue'
import Live2DPolaroidPanel from '../../../model-driver-live2d/src/panels/Live2DPolaroidPanel.vue'
import Live2DPreview from '../../../model-driver-live2d/src/panels/Live2DPreview.vue'
import Live2DPromptPanel from '../../../model-driver-live2d/src/panels/Live2DPromptPanel.vue'
import Live2DRenderPanel from '../../../model-driver-live2d/src/panels/Live2DRenderPanel.vue'
import Live2DStudioPanel from '../../../model-driver-live2d/src/panels/Live2DStudioPanel.vue'
import Live2DPicker from '../../../model-driver-live2d/src/picker/Live2DPicker.vue'

import { createImportEntry as createLive2DImportEntry } from '../../../model-driver-live2d/src/import'
import { createManager as createLive2DManager } from '../../../model-driver-live2d/src/manager'
import { LIVE2D_MANIFEST } from '../../../model-driver-live2d/src/manifest'
import { startProviderEntry as startLive2DProviderEntry } from '../../../model-driver-live2d/src/provider'

import runtimeResetCss from '@unocss/reset/tailwind.css?inline'
import runtimeUnoCss from 'virtual:uno.css?inline'

export { LIVE2D_MANIFEST as manifest }
export const startProviderEntry = startLive2DProviderEntry
export const createImportEntry = createLive2DImportEntry

const ENTRY_SPECIFIER = import.meta.url
const PICKER_ENTRY_SPECIFIER = new URL('./runtime-live2d-driver-picker.mjs', import.meta.url).href
const runtimeGlobal = globalThis as typeof globalThis & { __RUNTIME_LIVE2D_SFC_CSS__?: string }
if (!runtimeGlobal.__RUNTIME_LIVE2D_SFC_CSS__)
  throw new Error('The runtime Live2D bundle is missing its compiled SFC styles')
const runtimeStyle = `${runtimeResetCss}\n${runtimeUnoCss}\n${runtimeGlobal.__RUNTIME_LIVE2D_SFC_CSS__}`
  .replaceAll(':root', ':host')

function configureOwnI18n(app: App): void {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en: live2dLocales.en },
  })
  app.use(i18n)
  app.provide(I18nInjectionKey, i18n)
}

function defineDriverElement<ComponentType extends Component>(component: ComponentType, tag: string, fillsFlexSlot = false): string {
  const base = defineCustomElement(component as never, {
    configureApp: configureOwnI18n,
    styles: [runtimeStyle],
  })
  class DriverElement extends base {
    connectedCallback(): void {
      if (fillsFlexSlot) {
        // The picker root is the scroll area; the custom-element host must carry the flex
        // constraint or the shadow content grows past the dialog and never overflows.
        this.style.display = 'flex'
        this.style.flexDirection = 'column'
        this.style.flex = '1 1 0%'
        this.style.minHeight = '0'
      }
      else {
        this.style.display = 'block'
      }
      this.style.width = '100%'
      this.style.height = '100%'
      super.connectedCallback()
    }
  }
  if (!customElements.get(tag))
    // eslint-disable-next-line slop/no-chained-type-assertions -- Vue's custom-element constructor type omits the HTMLElement members the registry requires.
    customElements.define(tag, DriverElement as unknown as CustomElementConstructor)
  return tag
}

const mountTag = defineDriverElement(Live2DMount, 'airi-live2d-runtime-mount')

const panelDefinitions = [
  { id: 'live2d-appearance', label: 'model-drivers.live2d.panel.appearance', tag: defineDriverElement(Live2DAppearancePanel, 'airi-live2d-runtime-panel-appearance') },
  { id: 'live2d-parameters', label: 'model-drivers.live2d.panel.parameters', tag: defineDriverElement(Live2DParametersPanel, 'airi-live2d-runtime-panel-parameters') },
  { id: 'live2d-motion', label: 'model-drivers.live2d.panel.motion', tag: defineDriverElement(Live2DMotionPanel, 'airi-live2d-runtime-panel-motion') },
  { id: 'live2d-render', label: 'model-drivers.live2d.panel.render', tag: defineDriverElement(Live2DRenderPanel, 'airi-live2d-runtime-panel-render') },
  { id: 'live2d-prompt', label: 'model-drivers.live2d.panel.prompt', tag: defineDriverElement(Live2DPromptPanel, 'airi-live2d-runtime-panel-prompt') },
  { id: 'live2d-capabilities', label: 'model-drivers.live2d.panel.capabilities', tag: defineDriverElement(Live2DCapabilitiesPanel, 'airi-live2d-runtime-panel-capabilities') },
  { id: 'live2d-studio', label: 'model-drivers.live2d.panel.studio', tag: defineDriverElement(Live2DStudioPanel, 'airi-live2d-runtime-panel-studio') },
  { id: 'live2d-lhack', label: 'model-drivers.live2d.panel.lhack', tag: defineDriverElement(Live2DHackPanel, 'airi-live2d-runtime-panel-lhack') },
  { id: 'live2d-devtools', label: 'model-drivers.live2d.panel.devtools', tag: defineDriverElement(Live2DDevtoolsPanel, 'airi-live2d-runtime-panel-devtools') },
  { id: 'live2d-polaroid', label: 'model-drivers.live2d.panel.polaroid', tag: defineDriverElement(Live2DPolaroidPanel, 'airi-live2d-runtime-panel-polaroid') },
] as const

export const pickerTag = defineDriverElement(Live2DPicker, 'airi-live2d-runtime-picker', true)
const previewTag = defineDriverElement(Live2DPreview, 'airi-live2d-runtime-preview')

export function declarations() {
  return panelDefinitions.map(({ id, label, tag }) => ({
    id,
    label,
    component: async () => ({ default: tag }),
  }))
}

export function preview() {
  return Promise.resolve({ default: previewTag })
}

export default mountTag

export function createManager(handle: Parameters<typeof createLive2DManager>[0]) {
  const manager = createLive2DManager(handle)
  return {
    ...manager,
    async resolveEntrypoint(request: EntrypointRequest) {
      if (request.kind === 'picker')
        return { ok: true as const, value: { specifier: PICKER_ENTRY_SPECIFIER } }

      if (request.kind === 'provider' || request.kind === 'mount' || request.kind === 'panels' || request.kind === 'import')
        return { ok: true as const, value: { specifier: ENTRY_SPECIFIER } }

      return await manager.resolveEntrypoint(request)
    },
  }
}
