/**
 * Warm the driver that a card's stage is about to mount, before the stage mounts it.
 *
 * A cold stage window pays for two imports it cannot avoid: the driver's **provider** module (this window must run
 * the driver's code before it can receive a load) and its **mount** module (which pulls Pixi and the Live2D runtime).
 * `MountHost` asks for them one after the other, and both are cold on the first frame of a freshly created window.
 *
 * Nothing about the two asks depends on the other, and neither needs the mount to exist. So the window can start
 * both as soon as it knows which driver the active card binds — during the rest of `App`'s boot, while the page is
 * still rendering — and `MountHost`'s own asks then resolve from the adapter's caches (`ensureEntry` keeps the
 * running entry; `mountComponent` memoizes the imported module per address).
 *
 * **Best effort, and deliberately silent.** A card with no `avatar` has nothing to warm (legacy or unbound: the
 * legacy renderer has no entries at all), and a driver that fails to load here is reported by `MountHost` when it
 * asks for real — this function must not become a second place that decides whether a stage can render.
 */
import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import type { CardAvatarCarrier } from '@proj-airi/stage-ui/libs/model-drivers/binding'

import { RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { readCardBinding } from '@proj-airi/stage-ui/libs/model-drivers/binding'

export function preloadBoundStage(adapter: ModelDriverAdapter, card: CardAvatarCarrier | undefined): void {
  // The card's binding is read through the one module that parses it, so a partial or legacy `avatar` is the same
  // "nothing to warm" here as it is on the stage (§5.6 rows 1–3).
  const driverId = card
    ? readCardBinding(card).binding?.driverId
    : undefined
  if (!driverId)
    return

  // Two asks, one wait, and no `await`: this is a hint, not a step of the boot.
  void Promise.all([
    adapter.ensureEntry(driverId),
    adapter.mountComponent({
      driverId,
      surface: RendererMountSurfaceKind.STAGE,
      purpose: RendererMountPurpose.STAGE,
    }),
  ]).catch(() => {})
}
