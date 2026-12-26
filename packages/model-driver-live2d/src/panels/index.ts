/**
 * The Live2D panels entry (RFC 0002 §11).
 *
 * The declarations are a function rather than a constant because the adapter accepts either, and a function keeps
 * each panel's component out of the window's first paint: `component()` is the lazy import the host calls only when
 * that tab is active. Ten panels are the whole of this driver's UI — appearance, parameters, motion, render,
 * prompt, capabilities, studio, the L-HACK inspector, and the two devtools views — and the host decides where they
 * appear; the driver only says what it has.
 *
 * The Studio is declared here for the same reason the inspector is: the human names, aliases and notes it edits live
 * in this driver's records, and the prompt that follows a rename is published by this driver. The host offers the tab
 * and the mount; the vocabulary is the driver's.
 *
 * The inspector is declared here rather than kept in a host settings page because it edits *this* driver's model: it
 * needs a PIXI texture, a Cubism drawable id and the archive this package stores, and a host page that knew those
 * would be a second renderer (P3-D37).
 *
 * The labels are **i18n keys**, not the English words. The declaration is built outside any component instance, so it
 * cannot call `useI18n()`; a key is the only form that lets the host render a translated tab (the contract's rule:
 * "Host will attempt to resolve it with i18n service and fallback to raw value"). The records travel with this package
 * (P3-D23), so the tab reads correctly in a host that merged the driver's bundle and falls back to the key otherwise —
 * visibly wrong rather than invisibly wrong.
 */
import type { ModelDriverPanelDeclaration } from '@proj-airi/stage-renderer-sdk'

export function declarations(): ModelDriverPanelDeclaration[] {
  return [
    {
      id: 'live2d-appearance',
      label: 'model-drivers.live2d.panel.appearance',
      // A profile is a stage-shaped thing; a settings page with no stage still edits it, so no `surfaces` filter.
      component: () => import('./Live2DAppearancePanel.vue'),
    },
    {
      id: 'live2d-parameters',
      label: 'model-drivers.live2d.panel.parameters',
      component: () => import('./Live2DParametersPanel.vue'),
    },
    {
      id: 'live2d-motion',
      label: 'model-drivers.live2d.panel.motion',
      component: () => import('./Live2DMotionPanel.vue'),
    },
    {
      id: 'live2d-render',
      label: 'model-drivers.live2d.panel.render',
      component: () => import('./Live2DRenderPanel.vue'),
    },
    {
      id: 'live2d-prompt',
      label: 'model-drivers.live2d.panel.prompt',
      component: () => import('./Live2DPromptPanel.vue'),
    },
    {
      id: 'live2d-capabilities',
      label: 'model-drivers.live2d.panel.capabilities',
      component: () => import('./Live2DCapabilitiesPanel.vue'),
    },
    {
      id: 'live2d-studio',
      label: 'model-drivers.live2d.panel.studio',
      component: () => import('./Live2DStudioPanel.vue'),
    },
    {
      id: 'live2d-lhack',
      label: 'model-drivers.live2d.panel.lhack',
      component: () => import('./Live2DHackPanel.vue'),
    },
    {
      id: 'live2d-devtools',
      label: 'model-drivers.live2d.panel.devtools',
      component: () => import('./Live2DDevtoolsPanel.vue'),
    },
    {
      id: 'live2d-polaroid',
      label: 'model-drivers.live2d.panel.polaroid',
      component: () => import('./Live2DPolaroidPanel.vue'),
    },
  ]
}

/** The settings viewport's driver-owned preview; not a panel tab. */
export function preview() {
  return import('./Live2DPreview.vue')
}
