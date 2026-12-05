/**
 * Internal: one memoized Eventa invoke-event bundle per event id.
 *
 * Eventa derives every wire tag from the id string (`<id>-send`,
 * `<id>-receive`, …), so two independent `defineInvokeEventa` calls with the
 * same id interoperate. Memoizing still matters: it keeps object identity stable
 * within a realm, which is what the handler registries key on.
 */

import type { InvokeEventa } from '@moeru/eventa'

import { defineInvokeEventa } from '@moeru/eventa'

const events = new Map<string, InvokeEventa<unknown, unknown>>()

/** The invoke-event bundle for `eventId`, created on first use. */
export function eventaInvokeEvent(eventId: string): InvokeEventa<unknown, unknown> {
  let event = events.get(eventId)
  if (!event) {
    event = defineInvokeEventa<unknown, unknown>(eventId)
    events.set(eventId, event)
  }
  return event
}
