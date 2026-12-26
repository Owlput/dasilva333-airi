/**
 * A single-file runtime form of the real VRM driver.
 *
 * The app normally loads the VRM renderer entries from TypeScript source through its static
 * loader table. This entry is the runtime-plugin counterpart: it bundles the real manager,
 * provider, import entry, mount and panels with a private Vue runtime, and exposes the UI
 * through custom elements so the host never shares its Vue instance.
 */
import type { EntrypointRequest } from '@proj-airi/stage-renderer-sdk'
import type { App, Component } from 'vue'

import { defineCustomElement } from 'vue'
import { createI18n, I18nInjectionKey } from 'vue-i18n'

import vrmLocales from '../../../model-driver-vrm/src/locales'
import VRMMount from '../../../model-driver-vrm/src/mount/VRMMount.vue'
import VRMAppearancePanel from '../../../model-driver-vrm/src/panels/VRMAppearancePanel.vue'
import VRMCapabilitiesPanel from '../../../model-driver-vrm/src/panels/VRMCapabilitiesPanel.vue'
import VRMMotionPanel from '../../../model-driver-vrm/src/panels/VRMMotionPanel.vue'
import VRMPreview from '../../../model-driver-vrm/src/panels/VRMPreview.vue'
import VRMPromptPanel from '../../../model-driver-vrm/src/panels/VRMPromptPanel.vue'
import VRMRenderPanel from '../../../model-driver-vrm/src/panels/VRMRenderPanel.vue'
import VRMStudioPanel from '../../../model-driver-vrm/src/panels/VRMStudioPanel.vue'
import VRMPicker from '../../../model-driver-vrm/src/picker/VRMPicker.vue'

import { createImportEntry as createVRMImportEntry } from '../../../model-driver-vrm/src/import'
import { createManager as createVRMManager } from '../../../model-driver-vrm/src/manager'
import { VRM_MANIFEST } from '../../../model-driver-vrm/src/manifest'
import { startProviderEntry as startVRMProviderEntry } from '../../../model-driver-vrm/src/provider'

import runtimeResetCss from '@unocss/reset/tailwind.css?inline'
import runtimeUnoCss from 'virtual:uno.css?inline'

export { VRM_MANIFEST as manifest }
export const startProviderEntry = startVRMProviderEntry
export const createImportEntry = createVRMImportEntry

const ENTRY_SPECIFIER = import.meta.url
const PICKER_ENTRY_SPECIFIER = new URL('./runtime-vrm-driver-picker.mjs', import.meta.url).href
const runtimeGlobal = globalThis as typeof globalThis & { __RUNTIME_VRM_SFC_CSS__?: string }
// The build script prepends the SFC CSS Vite extracts as a JSON string. Both sheets go into
// each custom element's shadow root, so the plugin owns its styling.
if (!runtimeGlobal.__RUNTIME_VRM_SFC_CSS__)
  throw new Error('The runtime VRM bundle is missing its compiled SFC styles')
// NOTICE: the shadow theme comes only from the inherited `--airi-color-scheme` / `color-scheme`
// contract. `dark:` utilities compile to `@container style(--airi-color-scheme: dark)`, so
// `:root` → `:host` is only for non-theme custom properties: do not mirror the host's `html`
// class or add a per-element JS theme bridge.
const runtimeStyle = `${runtimeResetCss}\n${runtimeUnoCss}\n${runtimeGlobal.__RUNTIME_VRM_SFC_CSS__}`
  .replaceAll(':root', ':host')

function configureOwnI18n(app: App): void {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en: vrmLocales.en },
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

const mountTag = defineDriverElement(VRMMount, 'airi-vrm-runtime-mount')

const panelDefinitions = [
  { id: 'vrm-appearance', label: 'model-drivers.vrm.panel.appearance', tag: defineDriverElement(VRMAppearancePanel, 'airi-vrm-runtime-panel-appearance') },
  { id: 'vrm-motion', label: 'model-drivers.vrm.panel.motion', tag: defineDriverElement(VRMMotionPanel, 'airi-vrm-runtime-panel-motion') },
  { id: 'vrm-render', label: 'model-drivers.vrm.panel.render', tag: defineDriverElement(VRMRenderPanel, 'airi-vrm-runtime-panel-render') },
  { id: 'vrm-prompt', label: 'model-drivers.vrm.panel.prompt', tag: defineDriverElement(VRMPromptPanel, 'airi-vrm-runtime-panel-prompt') },
  { id: 'vrm-capabilities', label: 'model-drivers.vrm.panel.capabilities', tag: defineDriverElement(VRMCapabilitiesPanel, 'airi-vrm-runtime-panel-capabilities') },
  { id: 'vrm-studio', label: 'model-drivers.vrm.panel.studio', tag: defineDriverElement(VRMStudioPanel, 'airi-vrm-runtime-panel-studio') },
] as const

export const pickerTag = defineDriverElement(VRMPicker, 'airi-vrm-runtime-picker', true)
const previewTag = defineDriverElement(VRMPreview, 'airi-vrm-runtime-preview')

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

export function createManager(handle: Parameters<typeof createVRMManager>[0]) {
  const manager = createVRMManager(handle)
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
