/**
 * Pointer input for the mounts in one window, converted once into each mount's own box coordinates.
 * The box is read at dispatch time; points are neither clamped nor DPR-scaled; a subscription with no
 * live box is accepted and never called. Platform-cursor events carry `source: PLATFORM`.
 */
import type { RendererPointerEvent, RendererPointerService } from '../../contract/host-services'
import type { RendererMountPoint } from '../../contract/shared'

import {
  RendererPointerPhase,
  RendererPointerSource,
  RendererPointerType,
  RendererWheelMode,
} from '../../contract/host-services'

/** A mount's drawing box in viewport coordinates, CSS pixels. */
export interface PointerBox {
  left: number
  top: number
}

/** How the host answers "where is this mount now"; asked per dispatch, never cached. */
export type PointerBoxSource = () => PointerBox | undefined

/** The DOM event fields this conversion reads; structural, so no `lib.dom` is needed. */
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
  /** `Event.timeStamp`, when the platform supplies one. */
  timeStamp?: number
}

/** Hub options: the fallback clock and the subscriber error sink. */
export interface PointerHubOptions {
  /** The clock used when an event carries no usable timestamp. */
  now?: () => number
  /** A subscriber that throws is reported here instead of starving the other subscribers. */
  onError?: (mountId: string, error: unknown) => void
}

/** A platform cursor arrives as a synthesised `MOVE` with `pointerId: 0`. */
const PLATFORM_CURSOR_EVENT: RawPointerEvent = Object.freeze({
  phase: RendererPointerPhase.MOVE,
  pointerId: 0,
  pointerType: 'mouse',
  clientX: 0,
  clientY: 0,
  buttons: 0,
})

/** The per-window pointer hub: boxes, subscribers and the platform cursor. */
export interface PointerHub {
  /** Tell the hub where a mount's box is; `undefined` forgets it and makes its subscriptions inert. */
  setBox: (mountId: string, box: PointerBox | PointerBoxSource | undefined) => void
  /** Deliver one raw event, addressed to the mount it happened in. */
  dispatch: (mountId: string, event: RawPointerEvent) => void
  /**
   * Report the platform cursor in viewport CSS pixels. `undefined` forgets it without dispatching.
   */
  setPlatformCursor: (point: { x: number, y: number } | undefined) => void
  /** Drop a mount: its subscriptions stop receiving and its box is forgotten. */
  release: (mountId: string) => void
  /** The service the driver receives as `HostServices.pointer`. */
  service: RendererPointerService
  /** Forget every mount; what disposing the adapter calls. */
  dispose: () => void
}

/** Create the hub for one window. */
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

      // Seed a mount that subscribes while the cursor rests; it starts with a gaze instead of none.
      const seed = platformPointFor(mountId)
      if (seed)
        deliver(mountId, new Set([handler]), seed, PLATFORM_CURSOR_EVENT, RendererPointerSource.PLATFORM)

      let stopped = false
      return () => {
        if (stopped)
          return
        stopped = true
        handlers.delete(handler)
        // Only drop this closure's set: a released and re-registered mount has a new one.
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
      boxes.set(mountId, typeof box === 'function'
        ? box
        : () => box)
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
      platformCursor = point
        ? { x: point.x, y: point.y }
        : undefined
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

/** The one conversion: a raw event, its derived point and source become the contract's event. */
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
    ...(withButton && event.button !== undefined
      ? { button: event.button }
      : {}),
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
    at: typeof event.timeStamp === 'number' && Number.isFinite(event.timeStamp)
      ? event.timeStamp
      : now(),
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
