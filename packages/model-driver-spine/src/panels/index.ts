/**
 * The Spine panels entry (RFC 0002 §11).
 *
 * A function of declarations, each with a lazy `component()` — the host calls it only when the tab is active,
 * which keeps spine-webgl out of the window until a mount actually renders. The labels are **i18n keys**, not
 * English words (P3-D23): the declaration is built outside any component instance, so it cannot call
 * `useI18n()`; the host resolves the key and falls back to the raw value — visibly wrong rather than
 * invisibly wrong.
 *
 * Six panels: appearance (placement + variant + skin), motion (idle and its cycle), render (the view
 * knobs), studio (the vocabulary, annotated), prompt, capabilities. There is no import panel: a Spine model
 * carries its own animations, so the motion panel curates names rather than files.
 */
import type { ModelDriverPanelDeclaration } from '@proj-airi/stage-renderer-sdk'

export function declarations(): ModelDriverPanelDeclaration[] {
  return [
    {
      id: 'spine-appearance',
      label: 'model-drivers.spine.panel.appearance',
      // A profile is a stage-shaped thing; a settings page with no stage still edits it, so no `surfaces` filter.
      component: () => import('./SpineAppearancePanel.vue'),
    },
    {
      id: 'spine-motion',
      label: 'model-drivers.spine.panel.motion',
      component: () => import('./SpineMotionPanel.vue'),
    },
    {
      id: 'spine-render',
      label: 'model-drivers.spine.panel.render',
      component: () => import('./SpineRenderPanel.vue'),
    },
    {
      id: 'spine-prompt',
      label: 'model-drivers.spine.panel.prompt',
      component: () => import('./SpinePromptPanel.vue'),
    },
    {
      id: 'spine-studio',
      label: 'model-drivers.spine.panel.studio',
      component: () => import('./SpineStudioPanel.vue'),
    },
    {
      id: 'spine-capabilities',
      label: 'model-drivers.spine.panel.capabilities',
      component: () => import('./SpineCapabilitiesPanel.vue'),
    },
  ]
}

/** The settings viewport's driver-owned preview; not a panel tab. */
export function preview() {
  return import('./SpinePreview.vue')
}
