/**
 * The Live2D renderers currently drawing in this window, by surface.
 *
 * A driver panel is mounted by the host's chrome and gets `services`, a model id and a surface — never a renderer. The
 * renderer is driver-internal (P3-D36), so the only honest way for the driver's own tooling to reach the drawing it is
 * supposed to inspect is for the driver to keep its own index of what it is drawing. That is this module, and nothing
 * outside the package ever sees it: no adapter call, no contract field, no host state.
 *
 * **Keyed by surface, not by mount id.** A caller names a surface and a purpose (RFC §8.2), and mount identity is
 * explicitly *not* stable while a surface is — a panel that had to learn the preview's mount id would break the moment
 * the host re-registered the mount, and it would be naming something the contract says a caller does not own. One
 * surface in one window is one mount in practice, and the index answers the most recently registered one if a window
 * ever draws two.
 */
import type { RendererMountSurfaceKind, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { Live2DAuthoring, Live2DRenderer } from '../renderer/interface'

/** Everything a driver-owned UI may reach on a live renderer: what a character sees, and what an author edits. */
export type Live2DInspectableRenderer = Live2DRenderer & Live2DAuthoring

type Handler = (renderer: Live2DInspectableRenderer | undefined) => void

/** Surface → renderers in registration order. The last one is the current answer. */
const bySurface = new Map<RendererMountSurfaceKind, Live2DInspectableRenderer[]>()
const handlers = new Map<RendererMountSurfaceKind, Set<Handler>>()

function current(surface: RendererMountSurfaceKind): Live2DInspectableRenderer | undefined {
  const mounted = bySurface.get(surface)
  return mounted?.[mounted.length - 1]
}

function publish(surface: RendererMountSurfaceKind): void {
  const renderer = current(surface)
  for (const handler of Array.from(handlers.get(surface) ?? []))
    handler(renderer)
}

/**
 * Announce one renderer, and get the undo.
 *
 * Called by the mount that created it, so the lifetime is the mount's: a disposed renderer must be withdrawn in the
 * same breath, or a panel would edit a view whose canvas is gone.
 */
export function registerLiveRenderer(
  surface: RendererMountSurfaceKind,
  renderer: Live2DInspectableRenderer,
): Unsubscribe {
  const mounted = bySurface.get(surface) ?? []
  mounted.push(renderer)
  bySurface.set(surface, mounted)
  publish(surface)

  return () => {
    const list = bySurface.get(surface)
    if (!list)
      return
    const index = list.lastIndexOf(renderer)
    if (index >= 0)
      list.splice(index, 1)
    if (list.length === 0)
      bySurface.delete(surface)
    publish(surface)
  }
}

/** The renderer drawing one surface in this window, when there is one. */
export function liveRendererFor(surface: RendererMountSurfaceKind): Live2DInspectableRenderer | undefined {
  return current(surface)
}

/**
 * Follow what is drawing one surface.
 *
 * Answers immediately with the current renderer — a panel that mounted after the preview did not miss it — and again
 * on every registration and withdrawal. No polling, and no assumption about which of the two mounts first.
 */
export function watchLiveRenderers(surface: RendererMountSurfaceKind, handler: Handler): Unsubscribe {
  const registered = handlers.get(surface) ?? new Set<Handler>()
  registered.add(handler)
  handlers.set(surface, registered)
  handler(current(surface))

  return () => {
    const set = handlers.get(surface)
    if (!set)
      return
    set.delete(handler)
    if (set.size === 0)
      handlers.delete(surface)
  }
}
