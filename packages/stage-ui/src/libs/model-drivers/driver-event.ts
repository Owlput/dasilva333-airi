/**
 * Read a driver UI event from either a Vue component emit or a custom element dispatch.
 *
 * A Vue component hands its payload directly to the host's listener. A Vue custom element
 * dispatches `CustomEvent` with the emit arguments in `detail` (an array), so the host has to
 * unwrap the single argument before passing it through to the rest of the frame.
 */
export function driverEventPayload<Payload>(event: Payload | CustomEvent): Payload {
  if (!(event instanceof CustomEvent))
    return event as Payload

  const detail: unknown = event.detail
  return (Array.isArray(detail) && detail.length === 1 ? detail[0] : detail) as Payload
}
