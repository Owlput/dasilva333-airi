/**
 * A single-file runtime form of the real Spine driver.
 *
 * It follows the VRM lane: the real manager, provider, import entry, mount and panels are
 * bundled with a private Vue runtime, and every UI surface is exposed as a custom element.
 */
import type { EntrypointRequest } from '@proj-airi/stage-renderer-sdk'
import type { App, Component } from 'vue'

import { defineCustomElement } from 'vue'
import { createI18n, I18nInjectionKey } from 'vue-i18n'

import spineLocales from '../../../model-driver-spine/src/locales'
import SpineMount from '../../../model-driver-spine/src/mount/SpineMount.vue'
import SpineAppearancePanel from '../../../model-driver-spine/src/panels/SpineAppearancePanel.vue'
import SpineCapabilitiesPanel from '../../../model-driver-spine/src/panels/SpineCapabilitiesPanel.vue'
import SpineMotionPanel from '../../../model-driver-spine/src/panels/SpineMotionPanel.vue'
import SpinePreview from '../../../model-driver-spine/src/panels/SpinePreview.vue'
import SpinePromptPanel from '../../../model-driver-spine/src/panels/SpinePromptPanel.vue'
import SpineRenderPanel from '../../../model-driver-spine/src/panels/SpineRenderPanel.vue'
import SpineStudioPanel from '../../../model-driver-spine/src/panels/SpineStudioPanel.vue'
import SpinePicker from '../../../model-driver-spine/src/picker/SpinePicker.vue'

import { createImportEntry as createSpineImportEntry } from '../../../model-driver-spine/src/import'
import { createManager as createSpineManager } from '../../../model-driver-spine/src/manager'
import { SPINE_MANIFEST } from '../../../model-driver-spine/src/manifest'
import { startProviderEntry as startSpineProviderEntry } from '../../../model-driver-spine/src/provider'

import runtimeResetCss from '@unocss/reset/tailwind.css?inline'
import runtimeUnoCss from 'virtual:uno.css?inline'

export { SPINE_MANIFEST as manifest }
export const startProviderEntry = startSpineProviderEntry
export const createImportEntry = createSpineImportEntry

const ENTRY_SPECIFIER = import.meta.url
const PICKER_ENTRY_SPECIFIER = new URL('./runtime-spine-driver-picker.mjs', import.meta.url).href
const runtimeGlobal = globalThis as typeof globalThis & { __RUNTIME_SPINE_SFC_CSS__?: string }
if (!runtimeGlobal.__RUNTIME_SPINE_SFC_CSS__)
  throw new Error('The runtime Spine bundle is missing its compiled SFC styles')
const runtimeStyle = `${runtimeResetCss}\n${runtimeUnoCss}\n${runtimeGlobal.__RUNTIME_SPINE_SFC_CSS__}`
  .replaceAll(':root', ':host')

function configureOwnI18n(app: App): void {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en: spineLocales.en },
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

const mountTag = defineDriverElement(SpineMount, 'airi-spine-runtime-mount')

const panelDefinitions = [
  { id: 'spine-appearance', label: 'model-drivers.spine.panel.appearance', tag: defineDriverElement(SpineAppearancePanel, 'airi-spine-runtime-panel-appearance') },
  { id: 'spine-motion', label: 'model-drivers.spine.panel.motion', tag: defineDriverElement(SpineMotionPanel, 'airi-spine-runtime-panel-motion') },
  { id: 'spine-render', label: 'model-drivers.spine.panel.render', tag: defineDriverElement(SpineRenderPanel, 'airi-spine-runtime-panel-render') },
  { id: 'spine-prompt', label: 'model-drivers.spine.panel.prompt', tag: defineDriverElement(SpinePromptPanel, 'airi-spine-runtime-panel-prompt') },
  { id: 'spine-studio', label: 'model-drivers.spine.panel.studio', tag: defineDriverElement(SpineStudioPanel, 'airi-spine-runtime-panel-studio') },
  { id: 'spine-capabilities', label: 'model-drivers.spine.panel.capabilities', tag: defineDriverElement(SpineCapabilitiesPanel, 'airi-spine-runtime-panel-capabilities') },
] as const

export const pickerTag = defineDriverElement(SpinePicker, 'airi-spine-runtime-picker', true)
const previewTag = defineDriverElement(SpinePreview, 'airi-spine-runtime-preview')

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

export function createManager(handle: Parameters<typeof createSpineManager>[0]) {
  const manager = createSpineManager(handle)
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
