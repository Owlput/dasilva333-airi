/**
 * The dynamic half of a settings sidebar: what a page's own navigation *is*, when it is not a constant.
 *
 * Whether a settings route draws its own sidebar is the route's decision (`meta.sidebar`, resolved by
 * `stage-layouts/.../SettingsMasterDetail/settings-sidebar.ts`), and a route that declares one gets a component. That
 * component still has to learn its items **from the page** — Settings → Model's panels come from the driver,
 * asynchronously, and change when the card's model does — and a router child cannot pass props up to the layout.
 *
 * So the page publishes its items and its selection here and the sidebar component reads them. It is deliberately not a
 * Pinia store: nothing here is application state, it is one page's local answer ("which panels do I have, which one is
 * open") handed to a frame, and the page clears it the moment it unmounts.
 *
 * Three rules:
 *
 *   - **one publisher, one consumer.** The page sets and clears; the Model page's sidebar component reads. A page that
 *     sets a context and forgets to clear leaves the next visit showing a stale panel list, so the page clears on
 *     unmount.
 *   - **the page owns the selection.** `select` is the page's own setter, so the sidebar never learns what a panel is or
 *     which one should open — it renders labels and calls back.
 *   - **it is window-local.** This module lives in one renderer, like every Vue module: another window has its own.
 */
import type { ShallowRef } from 'vue'

import { shallowRef } from 'vue'

/** One entry in the contextual sidebar: what it says and what the page calls it. */
export interface SettingsSidebarItem {
  id: string
  label: string
}

/** What a settings page publishes to replace the hub nav. */
export interface SettingsSidebarContext {
  /** The section's title, already translated by the page that published it. */
  title: string
  /** A line under the title: the page's own one-line summary of what is being edited. */
  subtitle?: string
  items: SettingsSidebarItem[]
  /** The open item, or `undefined` while the page has not chosen one. */
  activeId?: string
  /** Ask the page to open one item. */
  select: (id: string) => void
}

const context: ShallowRef<SettingsSidebarContext | undefined> = shallowRef()

/** Publish (or replace) the context. Called by the page whenever its items or its selection change. */
export function setSettingsSidebarContext(next: SettingsSidebarContext): void {
  context.value = next
}

/** Take the context back, so the layout returns to the hub nav. */
export function clearSettingsSidebarContext(): void {
  context.value = undefined
}

/** Read the published context; `undefined` means "this page has no sidebar of its own". */
export function useSettingsSidebarContext(): ShallowRef<SettingsSidebarContext | undefined> {
  return context
}
