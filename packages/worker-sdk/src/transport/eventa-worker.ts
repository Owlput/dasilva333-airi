/**
 * Eventa transport, worker-side half: answer event ids from inside the thread
 * that runs the work.
 *
 * The shell (`serveWorker`) only sees {@link ServeConnection}, so this module is
 * where "we happen to be a Web Worker speaking Eventa" is decided and nowhere
 * else.
 */

import type { ServeConnection } from './types'

import { defineInvokeHandler, defineStreamInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'

import { eventaInvokeEvent } from './eventa-events'

/** A signal that never aborts, for handlers called without an abort controller. */
const NEVER_ABORTED = new AbortController().signal

export interface EventaServeConnectionOptions {
  /**
   * The port replies are posted through. Defaults to the worker global.
   *
   * NOTICE: Eventa's worker adapter binds its *inbound* listeners to the global
   * `self` regardless of this option, so an in-process test that supplies a
   * message port must also stub `self` for the worker half of the pair.
   */
  messagePort?: Omit<Worker, 'close' | 'start'>
}

/**
 * A serve connection backed by the Eventa Web Worker adapter.
 *
 * Use when:
 * - Writing a worker entry (`serveWorker(runtime, createEventaServeConnection())`).
 *
 * Returns:
 * - A {@link ServeConnection} whose handlers receive the caller's abort signal.
 */
export function createEventaServeConnection(options: EventaServeConnectionOptions = {}): ServeConnection {
  const { context } = createContext(options)

  return {
    handle(eventId, handler) {
      const event = eventaInvokeEvent(eventId)
      return defineInvokeHandler(context, event, (request, handlerOptions) =>
        handler(request, { signal: handlerOptions?.abortController?.signal ?? NEVER_ABORTED }))
    },

    handleStream(eventId, handler) {
      const event = eventaInvokeEvent(eventId)
      defineStreamInvokeHandler(context, event, async function* (request, handlerOptions) {
        const signal = handlerOptions?.abortController?.signal ?? NEVER_ABORTED
        yield* handler(request, { signal })
      })

      // Eventa registers the stream handler as three listeners rather than
      // through the handler registry `undefineInvokeHandler` walks, so remove
      // them directly.
      return () => {
        context.off(event.sendEvent)
        context.off(event.sendEventStreamEnd)
        context.off(event.sendEventAbort)
      }
    },

    close() {
      context.abort(new DOMException('worker-sdk: serve connection closed', 'AbortError'))
    },
  }
}
