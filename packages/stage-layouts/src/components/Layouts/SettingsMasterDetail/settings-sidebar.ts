/**
 * Which sidebar the settings layout draws.
 *
 * The layout has exactly one `<aside>`, and three possible answers for it:
 *
 *   - **the app-wide navigation** (`SettingsSidebarNav`) — the default, and the sidebar of every settings section;
 *   - **the route's own sidebar** — a page whose navigation is not the settings catalog. Settings → Model is the first:
 *     its navigation is the driver's panels, not the list of other settings pages;
 *   - **nothing** — no aside at all, and the content takes the full width.
 *
 * The choice belongs to the **route**, through `meta.sidebar`, because it is a property of the page rather than of a
 * store or a clock:
 *
 * ```yaml
 * meta:
 *   sidebar: model-panels   # an id from the registry below
 *   sidebar: none           # or `false` — no aside at all
 * ```
 *
 * A route cannot import a component — the routes here are file-based and their meta is YAML — so an id is resolved
 * through a registry. That registry is the **injection point**: a package registers the sidebar it ships, an app
 * registers its own, and the layout never imports any sidebar by name. `registerSettingsSidebar` is meant to be called
 * at module load or at bootstrap; the registry is reactive, so a registration that lands after the layout's first
 * render still applies.
 *
 * Three rules worth keeping:
 *
 *   - **an unknown id is the default, not an empty aside.** A missing registration is a wiring bug, and a blank column
 *     is the failure mode that looks like a broken layout instead of a missing one.
 *   - **`'none'` and `false` are the same answer.** YAML gives a boolean naturally and a string reads better in a
 *     config, so both are accepted rather than making the route remember which one this file prefers.
 *   - **a component object is allowed too.** A programmatic router can hand one over directly; the registry exists for
 *     the YAML case, not because a component has to travel as a string.
 */
import type { Component } from 'vue'

import { markRaw, shallowReactive } from 'vue'

import ModelPanelsSidebar from './ModelPanelsSidebar.vue'

/** What the layout should draw in its aside. */
export type SettingsSidebarChoice
  = | { kind: 'default' }
    | { kind: 'none' }
    | { kind: 'component', component: Component }

/**
 * The id the Model page's route names (`sidebar: model-panels`).
 *
 * A constant rather than a literal in the route because two files have to agree on it, and a typo would silently fall
 * back to the app-wide nav instead of failing.
 */
export const SETTINGS_SIDEBAR_MODEL_PANELS = 'model-panels'

/**
 * The injected sidebars, by id.
 *
 * Reactive because a package may register while a route is already rendering — the layout recomputes and the aside
 * swaps, rather than being stuck on the default until a reload.
 */
const registry = shallowReactive(new Map<string, Component>())

/** Inject one sidebar under an id. Registering the same id again replaces it. */
export function registerSettingsSidebar(id: string, component: Component): void {
  registry.set(id, markRaw(component))
}

function isComponent(value: unknown): value is Component {
  return typeof value === 'function' || (typeof value === 'object' && value !== null)
}

/**
 * Resolve `route.meta.sidebar` into what the layout renders.
 *
 * Anything unrecognised is the default: a route that misspells an id gets the app-wide navigation, which is still
 * navigation, rather than a page with no way out.
 */
export function resolveSettingsSidebar(spec: unknown): SettingsSidebarChoice {
  if (spec === false || spec === 'none')
    return { kind: 'none' }

  if (isComponent(spec)) {
    return {
      kind: 'component',
      component: markRaw(spec),
    }
  }

  if (typeof spec === 'string') {
    const component = registry.get(spec)
    return component
      ? { kind: 'component', component }
      : { kind: 'default' }
  }

  return { kind: 'default' }
}

// The one sidebar this package ships. The route selects it; the layout still imports it only through the registry.
registerSettingsSidebar(SETTINGS_SIDEBAR_MODEL_PANELS, ModelPanelsSidebar)
