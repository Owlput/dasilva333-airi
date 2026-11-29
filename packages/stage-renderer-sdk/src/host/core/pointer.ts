/**
 * Pointer input for the mounts in one window, converted once (§5.2, exit criterion 6, P2-D16).
 *
 * The contract says a renderer receives pointer events already in **its own box's** coordinates
 * (`RendererPointerEvent.point`, `RendererPointerService`). Something has to do that subtraction, and this module is
 * that something: the host UI that owns a mount's element measures the element and feeds the raw event here; a
 * renderer subscribes through `services.pointer` and never touches `clientX`/`getBoundingClientRect` itself.
 *
 * Four rules, and why each is a rule rather than a choice:
 *
 *   1. **Per mount, by id.** A window can host several mounts of the same driver (`acting` and `preview` side by side),
 *      each with its own box. A subscription names the mount it wants, and a dispatch names the mount it happened in,
 *      so one box's coordinates can never reach another box's drawing.
 *   2. **The box is read at dispatch time, not at subscribe time.** A mount moves and resizes while it lives — layout,
 *      scrolling, a window resize, a drag — and a box captured once would convert every later event against stale
 *      geometry.
 *   3. **No clamping and no scaling.** A point may be negative or beyond the box while a gesture is captured, which the
 *      contract explicitly permits; device-pixel-ratio scaling is the renderer's business, because the contract's
 *      space is CSS pixels.
 *   4. **A subscription for an id with no live box is accepted and never called.** That is the contract's wording for a
 *      renderer that subscribes before its host measured it, and it is also what keeps a released mount from receiving
 *      anything after its element is gone.
 *
 * There is a second **source**, not a second conversion (P3-D31). A DOM event only exists while the cursor is over the
 * page, so a gaze driven by one freezes at the last interior point the moment the cursor leaves the window — which on
 * a desktop stage is most of the time. `setPlatformCursor` lets the host report where the platform says the cursor is
 * (the desktop app polls the OS cursor in main), and the hub delivers that through the same per-mount subscription, in
 * the same box-relative space, so the only thing a renderer has to know about the difference is which source a position
 * came from: the browser's measurement of the content area, or a screen point converted against the same box. Both
 * describe one cursor and they do not agree exactly, so the contract says a renderer **SHOULD** follow the platform one
 * when it has it (Amendment 3) rather than steering by two numbers that differ by the window frame.
 *
 * This module is pure: no DOM, no Vue, no window. The element, the listeners and the measurement belong to the host UI
 * (`MountHost.vue`); everything that can be asserted about the conversion is assertable in Node.
 */
import type { RendererPointerEvent, RendererPointerService } from '../../contract/host-services'
import type { RendererMountPoint } from '../../contract/shared'

import {
  RendererPointerPhase,
  RendererPointerSource,
  RendererPointerType,
  RendererWheelMode,
} from '../../contract/host-services'

/** A mount's drawing box in viewport coordinates, CSS pixels — the two numbers a conversion needs. */
export interface PointerBox {
  left: number
  top: number
}

/** How the host answers "where is this mount now"; asked per dispatch, never cached. */
export type PointerBoxSource = () => PointerBox | undefined

/**
 * The subset of a DOM `PointerEvent`/`WheelEvent` this conversion reads.
 *
 * Structural rather than the DOM type so the host UI can pass the real event, a test can pass an object literal, and
 * this package does not need `lib.dom` to compile its host core.
 */
export interface RawPointerEvent {
  phase: RendererPointerPhase
  pointerId: number
  clientX: number
  clientY: number
  /** `PointerEvent.pointerType` as the platform reports it: `mouse`, `touch`, `pen`, or something else. */
  pointerType?: string
  buttons?: number
  button?: number
  wheel?: { deltaX: number, deltaY: number, deltaZ?: number, deltaMode?: number }
  modifiers?: { alt?: boolean, ctrl?: boolean, meta?: boolean, shift?: boolean }
  /** `Event.timeStamp`, so a gesture can be timed by the platform's clock when it has one. */
  timeStamp?: number
}

export interface PointerHubOptions {
  /** The clock used when an event carries no usable timestamp. */
  now?: () => number
  /** A subscriber that throws is reported here instead of starving the other subscribers. */
  onError?: (mountId: string, error: unknown) => void
}

/**
 * The event a platform cursor is delivered as: a synthesised `MOVE`, because that is what it is.
 *
 * `pointerId: 0` is "not a pointer device this window tracks" rather than a guess at a real one, and the point is
 * supplied separately — the hub converts the platform position against the mount's box exactly like a DOM move.
 */
const PLATFORM_CURSOR_EVENT: RawPointerEvent = Object.freeze({
  phase: RendererPointerPhase.MOVE,
  pointerId: 0,
  pointerType: 'mouse',
  clientX: 0,
  clientY: 0,
  buttons: 0,
})

export interface PointerHub {
  /**
   * Tell the hub where a mount's box is.
   *
   * A snapshot is enough for a fixed box; a function is what a live element wants, because it is re-read per dispatch.
   * Passing `undefined` forgets the box, which makes the mount's subscriptions inert rather than wrong.
   */
  setBox: (mountId: string, box: PointerBox | PointerBoxSource | undefined) => void
  /**
   * Deliver one raw event, addressed to the mount it happened in.
   *
   * A dispatch with no subscriber does nothing at all — no box read, no allocation — which matters because pointer
   * moves arrive far more often than anything else the host handles.
   */
  dispatch: (mountId: string, event: RawPointerEvent) => void
  /**
   * Report where the platform says the cursor is, in **viewport CSS pixels** (P3-D31).
   *
   * The host feeds this from a source that keeps answering outside its own window — the desktop app polls the OS
   * cursor in main — because the DOM cannot: there is no `pointermove` once the cursor has left the page. Every mount
   * with a box receives it as a `MOVE` in its own coordinates, marked `source: PLATFORM` so a renderer can prefer it
   * over the element's own measurement of the same cursor; a point outside the box is delivered as-is, unclamped, like
   * a captured gesture.
   *
   * `undefined` forgets the position (the source went away). It dispatches nothing: forgetting where the cursor is
   * must not fabricate a position, and a mount that already had one keeps it until its element says it left.
   */
  setPlatformCursor: (point: { x: number, y: number } | undefined) => void
  /** Drop a mount: its subscriptions stop receiving and its box is forgotten. What unmounting a mount calls. */
  release: (mountId: string) => void
  /** The service the driver receives as `HostServices.pointer`. */
  service: RendererPointerService
  /** Forget every mount. What disposing the adapter calls. */
  dispose: () => void
}

export function createPointerHub(options: PointerHubOptions = {}): PointerHub {
  const now = options.now ?? (() => Date.now())
  const boxes = new Map<string, PointerBoxSource>()
  const subscribers = new Map<string, Set<(event: RendererPointerEvent) => void>>()
  let platformCursor: { x: number, y: number } | undefined

  const readBox = (mountId: string): PointerBox | undefined => {
    const source = boxes.get(mountId)
    if (!source)
      return undefined
    try {
      return source()
    }
    catch {
      // A measurement can throw when the element is mid-teardown; that is "no box right now", not a broken mount.
      return undefined
    }
  }

  /** One delivery to one mount's handlers, with the point already converted for that mount. */
  const deliver = (
    mountId: string,
    handlers: Set<(event: RendererPointerEvent) => void>,
    point: RendererMountPoint,
    event: RawPointerEvent,
    source: RendererPointerSource,
  ): void => {
    const converted = toRendererEvent(event, point, now, source)
    for (const handler of [...handlers]) {
      try {
        handler(converted)
      }
      catch (error) {
        options.onError?.(mountId, error)
      }
    }
  }

  /** A platform position converted for one mount, or `undefined` when that mount cannot receive it right now. */
  const platformPointFor = (mountId: string): RendererMountPoint | undefined => {
    const box = readBox(mountId)
    if (!box || !platformCursor)
      return undefined
    return { x: platformCursor.x - box.left, y: platformCursor.y - box.top }
  }

  const service: RendererPointerService = {
    subscribe(mountId, handler) {
      const handlers = subscribers.get(mountId) ?? new Set()
      handlers.add(handler)
      subscribers.set(mountId, handlers)

      // A mount that loads while the cursor is resting somewhere never receives a DOM move until it is moved again,
      // so it is told where the platform cursor is now: the renderer starts with a gaze instead of no gaze at all.
      const seed = platformPointFor(mountId)
      if (seed)
        deliver(mountId, new Set([handler]), seed, PLATFORM_CURSOR_EVENT, RendererPointerSource.PLATFORM)

      let stopped = false
      return () => {
        if (stopped)
          return
        stopped = true
        handlers.delete(handler)
        // Only drop the map entry this closure was created for: a mount that was released and re-registered has a new
        // set, and a late unsubscribe from the old subscription must not silence the new one.
        if (handlers.size === 0 && subscribers.get(mountId) === handlers)
          subscribers.delete(mountId)
      }
    },
  }

  return {
    setBox(mountId, box) {
      if (!box) {
        boxes.delete(mountId)
        return
      }
      boxes.set(mountId, typeof box === 'function' ? box : () => box)
    },

    dispatch(mountId, event) {
      const handlers = subscribers.get(mountId)
      if (!handlers || handlers.size === 0)
        return

      const box = readBox(mountId)
      if (!box)
        return

      deliver(
        mountId,
        handlers,
        { x: event.clientX - box.left, y: event.clientY - box.top },
        event,
        RendererPointerSource.ELEMENT,
      )
    },

    setPlatformCursor(point) {
      platformCursor = point ? { x: point.x, y: point.y } : undefined
      if (!platformCursor)
        return

      for (const [mountId, handlers] of subscribers) {
        if (handlers.size === 0)
          continue
        const converted = platformPointFor(mountId)
        if (converted)
          deliver(mountId, handlers, converted, PLATFORM_CURSOR_EVENT, RendererPointerSource.PLATFORM)
      }
    },

    release(mountId) {
      boxes.delete(mountId)
      subscribers.delete(mountId)
    },

    service,

    dispose() {
      boxes.clear()
      subscribers.clear()
      platformCursor = undefined
    },
  }
}

/**
 * The one conversion: a raw event, the point already derived from a box and the source it was measured by become the
 * contract's event.
 *
 * Split out because every field's rule is worth asserting on its own — `button` exists only where a button changed,
 * `wheel` only on a wheel event, an unknown `pointerType` is `UNKNOWN` rather than a guess, and the source is carried
 * through untouched because only the renderer knows whether it steers by the cursor (Amendment 3).
 */
export function toRendererEvent(
  event: RawPointerEvent,
  point: RendererMountPoint,
  now: () => number,
  source: RendererPointerSource,
): RendererPointerEvent {
  const withButton = event.phase === RendererPointerPhase.DOWN || event.phase === RendererPointerPhase.UP

  return {
    phase: event.phase,
    source,
    pointerId: event.pointerId,
    pointerType: toPointerType(event.pointerType),
    point: { x: point.x, y: point.y },
    buttons: event.buttons ?? 0,
    ...(withButton && event.button !== undefined ? { button: event.button } : {}),
    ...(event.phase === RendererPointerPhase.WHEEL && event.wheel
      ? {
          wheel: {
            deltaX: event.wheel.deltaX,
            deltaY: event.wheel.deltaY,
            deltaZ: event.wheel.deltaZ ?? 0,
            mode: toWheelMode(event.wheel.deltaMode),
          },
        }
      : {}),
    modifiers: {
      alt: event.modifiers?.alt ?? false,
      ctrl: event.modifiers?.ctrl ?? false,
      meta: event.modifiers?.meta ?? false,
      shift: event.modifiers?.shift ?? false,
    },
    at: typeof event.timeStamp === 'number' && Number.isFinite(event.timeStamp) ? event.timeStamp : now(),
  }
}

function toPointerType(pointerType: string | undefined): RendererPointerType {
  switch (pointerType) {
    case 'mouse':
      return RendererPointerType.MOUSE
    case 'touch':
      return RendererPointerType.TOUCH
    case 'pen':
      return RendererPointerType.PEN
    default:
      return RendererPointerType.UNKNOWN
  }
}

function toWheelMode(deltaMode: number | undefined): RendererWheelMode {
  switch (deltaMode) {
    case 1:
      return RendererWheelMode.LINE
    case 2:
      return RendererWheelMode.PAGE
    default:
      return RendererWheelMode.PIXEL
  }
}
