/**
 * The MMD panels entry (RFC 0002 §11).
 *
 * The declarations are a function rather than a constant because the adapter accepts either, and a function
 * keeps each panel's component out of the window's first paint: `component()` is the lazy import the host
 * calls only when that tab is active. Six panels are this driver's settings UI — appearance, motion, render,
 * prompt, studio, capabilities.
 *
 * The labels are **i18n keys**, not the English words (P3-D23): the declaration is built outside any component
 * instance, so it cannot call `useI18n()`; the host resolves the key and falls back to the raw value — visibly
 * wrong rather than invisibly wrong.
 */
import type { ModelDriverPanelDeclaration } from '@proj-airi/stage-renderer-sdk'

export function declarations(): ModelDriverPanelDeclaration[] {
  return [
    {
      id: 'mmd-appearance',
      label: 'model-drivers.mmd.panel.appearance',
      // A profile is a stage-shaped thing; a settings page with no stage still edits it, so no `surfaces` filter.
      component: () => import('./MMDAppearancePanel.vue'),
    },
    {
      id: 'mmd-motion',
      label: 'model-drivers.mmd.panel.motion',
      component: () => import('./MMDMotionPanel.vue'),
    },
    {
      id: 'mmd-render',
      label: 'model-drivers.mmd.panel.render',
      component: () => import('./MMDRenderPanel.vue'),
    },
    {
      id: 'mmd-prompt',
      label: 'model-drivers.mmd.panel.prompt',
      component: () => import('./MMDPromptPanel.vue'),
    },
    {
      id: 'mmd-studio',
      label: 'model-drivers.mmd.panel.studio',
      component: () => import('./MMDStudioPanel.vue'),
    },
    {
      id: 'mmd-capabilities',
      label: 'model-drivers.mmd.panel.capabilities',
      component: () => import('./MMDCapabilitiesPanel.vue'),
    },
  ]
}

/** The settings viewport's driver-owned preview; not a panel tab. */
export function preview() {
  return import('./MMDPreview.vue')
}
