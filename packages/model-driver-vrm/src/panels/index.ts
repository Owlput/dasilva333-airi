/**
 * The VRM panels entry (RFC 0002 §11).
 *
 * The declarations are a function rather than a constant because the adapter accepts either, and a function
 * keeps each panel's component out of the window's first paint: `component()` is the lazy import the host
 * calls only when that tab is active. Six panels are this driver's settings UI — appearance, motion, render,
 * prompt, capabilities, studio. No inspection panel yet: the V-HACK equivalent joins the format when its authoring
 * layer is ported, and the host hides the tab list's absences gracefully.
 *
 * The labels are **i18n keys**, not the English words (P3-D23): the declaration is built outside any component
 * instance, so it cannot call `useI18n()`; the host resolves the key and falls back to the raw value — visibly
 * wrong rather than invisibly wrong.
 */
import type { ModelDriverPanelDeclaration } from '@proj-airi/stage-renderer-sdk'

export function declarations(): ModelDriverPanelDeclaration[] {
  return [
    {
      id: 'vrm-appearance',
      label: 'model-drivers.vrm.panel.appearance',
      // A profile is a stage-shaped thing; a settings page with no stage still edits it, so no `surfaces` filter.
      component: () => import('./VRMAppearancePanel.vue'),
    },
    {
      id: 'vrm-motion',
      label: 'model-drivers.vrm.panel.motion',
      component: () => import('./VRMMotionPanel.vue'),
    },
    {
      id: 'vrm-render',
      label: 'model-drivers.vrm.panel.render',
      component: () => import('./VRMRenderPanel.vue'),
    },
    {
      id: 'vrm-prompt',
      label: 'model-drivers.vrm.panel.prompt',
      component: () => import('./VRMPromptPanel.vue'),
    },
    {
      id: 'vrm-capabilities',
      label: 'model-drivers.vrm.panel.capabilities',
      component: () => import('./VRMCapabilitiesPanel.vue'),
    },
    {
      id: 'vrm-studio',
      label: 'model-drivers.vrm.panel.studio',
      component: () => import('./VRMStudioPanel.vue'),
    },
  ]
}

/** The settings viewport's driver-owned preview; not a panel tab. */
export function preview() {
  return import('./VRMPreview.vue')
}
