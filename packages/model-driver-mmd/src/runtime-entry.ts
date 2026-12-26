/**
 * A single-file runtime form of the real MMD driver.
 *
 * It follows the VRM lane: the real manager, provider, import entry, mount and panels are
 * bundled with a private Vue runtime, and every UI surface is exposed as a custom element.
 */
import type { EntrypointRequest } from '@proj-airi/stage-renderer-sdk'
import type { App, Component } from 'vue'

import { defineCustomElement } from 'vue'
import { createI18n, I18nInjectionKey } from 'vue-i18n'

import mmdLocales from './locales'
import MMDMount from './mount/MMDMount.vue'
import MMDAppearancePanel from './panels/MMDAppearancePanel.vue'
import MMDCapabilitiesPanel from './panels/MMDCapabilitiesPanel.vue'
import MMDMotionPanel from './panels/MMDMotionPanel.vue'
import MMDPreview from './panels/MMDPreview.vue'
import MMDPromptPanel from './panels/MMDPromptPanel.vue'
import MMDRenderPanel from './panels/MMDRenderPanel.vue'
import MMDStudioPanel from './panels/MMDStudioPanel.vue'
import MMDPicker from './picker/MMDPicker.vue'

import { createImportEntry as createMMDImportEntry } from './import'
import { createManager as createMMDManager } from './manager'
import { MMD_MANIFEST } from './manifest'
import { startProviderEntry as startMMDProviderEntry } from './provider'

import runtimeResetCss from '@unocss/reset/tailwind.css?inline'
import runtimeUnoCss from 'virtual:uno.css?inline'

export { MMD_MANIFEST as manifest }
export const locales = mmdLocales
export const startProviderEntry = startMMDProviderEntry
export const createImportEntry = createMMDImportEntry

const ENTRY_SPECIFIER = import.meta.url
const runtimeGlobal = globalThis as typeof globalThis & { __AIRI_RUNTIME_SFC_CSS__?: string }
if (!runtimeGlobal.__AIRI_RUNTIME_SFC_CSS__)
  throw new Error('The runtime MMD bundle is missing its compiled SFC styles')
const runtimeStyle = `${runtimeResetCss}\n${runtimeUnoCss}\n${runtimeGlobal.__AIRI_RUNTIME_SFC_CSS__}`
  .replaceAll(':root', ':host')

function configureOwnI18n(app: App): void {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en: mmdLocales.en },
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

const mountTag = defineDriverElement(MMDMount, 'airi-mmd-runtime-mount')

const panelDefinitions = [
  { id: 'mmd-appearance', label: 'model-drivers.mmd.panel.appearance', tag: defineDriverElement(MMDAppearancePanel, 'airi-mmd-runtime-panel-appearance') },
  { id: 'mmd-motion', label: 'model-drivers.mmd.panel.motion', tag: defineDriverElement(MMDMotionPanel, 'airi-mmd-runtime-panel-motion') },
  { id: 'mmd-render', label: 'model-drivers.mmd.panel.render', tag: defineDriverElement(MMDRenderPanel, 'airi-mmd-runtime-panel-render') },
  { id: 'mmd-prompt', label: 'model-drivers.mmd.panel.prompt', tag: defineDriverElement(MMDPromptPanel, 'airi-mmd-runtime-panel-prompt') },
  { id: 'mmd-studio', label: 'model-drivers.mmd.panel.studio', tag: defineDriverElement(MMDStudioPanel, 'airi-mmd-runtime-panel-studio') },
  { id: 'mmd-capabilities', label: 'model-drivers.mmd.panel.capabilities', tag: defineDriverElement(MMDCapabilitiesPanel, 'airi-mmd-runtime-panel-capabilities') },
] as const

export const pickerTag = defineDriverElement(MMDPicker, 'airi-mmd-runtime-picker', true)
const previewTag = defineDriverElement(MMDPreview, 'airi-mmd-runtime-preview')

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

export function createManager(handle: Parameters<typeof createMMDManager>[0]) {
  const manager = createMMDManager(handle)
  return {
    ...manager,
    async resolveEntrypoint(request: EntrypointRequest) {
      if (request.kind === 'picker' || request.kind === 'provider' || request.kind === 'mount' || request.kind === 'panels' || request.kind === 'import')
        return { ok: true as const, value: { specifier: ENTRY_SPECIFIER } }

      return await manager.resolveEntrypoint(request)
    },
  }
}
