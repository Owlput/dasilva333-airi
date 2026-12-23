/**
 * Feed this window's platform cursor into the driver host's pointer hub (P3-D31).
 *
 * The contract hands a renderer its pointer in the mount's own box coordinates, and a DOM event is the usual source
 * (P2-D16). A DOM event has one gap that matters on a desktop stage: it only exists while the cursor is over the page,
 * so the moment the cursor leaves the window — or moves onto an overlay that is not a descendant of the mount — a gaze
 * driven by it freezes at the last interior point. The desktop app already polls the OS cursor in main for exactly
 * this reason (window-border hit testing, control-strip geometry), and this composable is the one line that also
 * reports it to the pointer hub, so a driver's gaze keeps following the cursor across the whole desktop.
 *
 * What it does **not** do: convert anything. The hub subtracts the mount's box and dispatches a `MOVE` in the same
 * space a DOM event arrives in, stamped `source: PLATFORM` so a renderer that steers by the cursor can prefer it over
 * the element's own measurement of the same pointer (`host/core/pointer.ts`). A window without a platform cursor (web,
 * Pocket) simply never calls this and keeps the DOM stream it always had.
 */
import type { ShallowRef } from 'vue'

import { onScopeDispose, watchEffect } from 'vue'

/**
 * Where the platform says the cursor is, in **window** CSS pixels.
 *
 * Answers `undefined` when the platform has no answer: a window that never asked for one, a platform without a
 * cursor, or one that has not seen the cursor yet (a source that has never fired reports `0, 0`, which is the
 * window's corner and not a position). An `undefined` run forgets what the hub held and dispatches nothing.
 */
export type PlatformCursorSource = () => { x: number, y: number } | undefined

/** The part of a driver host this composable feeds: its per-window adapter ref. */
export interface PlatformCursorHub {
  setPlatformCursor: (point: { x: number, y: number } | undefined) => void
}

export interface PlatformCursorHost {
  adapter: ShallowRef<{ pointer: PlatformCursorHub } | undefined>
}

/**
 * Wire one window's platform cursor into its driver host.
 *
 * Called once per window that hosts a stage, with the host every surface reads. A window with no host — web, Pocket —
 * returns immediately, which is the same "no adapter, no driver" rule the stage itself follows (P3-D26).
 */
export function usePlatformCursor(host: PlatformCursorHost | undefined, cursor: PlatformCursorSource): void {
  if (!host)
    return

  const stop = watchEffect(() => {
    // Read *inside* the effect: `adapter` is a shallow ref filled in after the bootstrap resolves, and a surface that
    // captured it at setup time would keep feeding nothing for the life of the window.
    const adapter = host.adapter.value
    if (!adapter)
      return
    adapter.pointer.setPlatformCursor(cursor())
  })

  onScopeDispose(() => {
    stop()
    // The window is going away; forgetting the position is what keeps a late platform source from driving a disposed
    // hub. The hub dispatches nothing for it, so no renderer sees a fabricated position.
    host.adapter.value?.pointer.setPlatformCursor(undefined)
  })
}
