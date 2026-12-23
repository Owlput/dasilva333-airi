/**
 * Eventa transport, main-thread half: invoke/stream over a real `Worker`.
 *
 * Adapts Eventa's Web Worker adapter to {@link ClientConnection}. What this file
 * adds on top of Eventa is the part Eventa does not provide:
 *
 * - **Liveness for streams.** Eventa aborts pending *unary* invokes when the
 *   worker errors (`context.abort`), but its stream client never watches the
 *   context signal, so a stream to a dead worker waits forever. Every call here
 *   carries its own controller that the fault path aborts, which is what turns
 *   "the worker died during module evaluation" into a rejection instead of a
 *   hang.
 * - **One fault vocabulary.** Everything the adapter reports is normalized into
 *   a {@link WorkerFault} before it reaches the client or a caller.
 */

import type { WorkerFault } from '../faults'
import type { CallOptions, ClientConnection, ClientTransport } from './types'

import { defineInvoke, defineStreamInvoke } from '@moeru/eventa'
import { createContext, workerErrorEvent } from '@moeru/eventa/adapters/webworkers'

import { toWorkerFault } from '../faults'
import { eventaInvokeEvent } from './eventa-events'
import { linkSignals } from './signal'

/** The worker members the Eventa Web Worker adapter touches. */
export type EventaWorker = Pick<Worker, 'onmessage' | 'onerror' | 'onmessageerror' | 'postMessage' | 'terminate'>

export interface EventaClientTransportOptions {
  /**
   * Spawn one worker. Called once per connection, so a respawn after a crash is
   * just another call.
   */
  createWorker: () => EventaWorker
}

/**
 * Eventa invoke/stream over a `Worker`.
 *
 * Use when:
 * - The worker is a Web Worker (or anything exposing `postMessage`,
 *   `onmessage`, `onerror`, `onmessageerror`, `terminate`).
 *
 * Returns:
 * - A {@link ClientTransport}; each `connect()` spawns a worker and opens the
 *   paired connection.
 */
export function createEventaClientTransport(options: EventaClientTransportOptions): ClientTransport {
  return {
    connect(): ClientConnection {
      const worker = options.createWorker()
      const { context } = createContext(worker as Worker)

      let terminated = false
      let reportedFault: WorkerFault | null = null
      const inFlight = new Set<AbortController>()
      const faultListeners = new Set<(fault: WorkerFault) => void>()

      /**
       * The single fault path: notify once, hard-stop every in-flight call, and
       * remember the fault so the client can label the resulting rejections.
       */
      function reportFault(fault: WorkerFault): void {
        if (reportedFault)
          return
        reportedFault = fault
        for (const controller of inFlight)
          controller.abort(new DOMException('worker-sdk: worker connection faulted', 'AbortError'))
        inFlight.clear()
        for (const listener of faultListeners)
          listener(fault)
      }

      // `fatal` (onerror), `messageerror` and `parse` all mean the pipe can no
      // longer be trusted. The adapter emits all three on this one event.
      context.on(workerErrorEvent, (payload) => {
        reportFault(toWorkerFault(payload.body?.error))
      })

      /** Register a per-call controller, unless the connection is already dead. */
      function begin(options: CallOptions | undefined): { controller: AbortController, signal: AbortSignal } {
        const controller = new AbortController()
        if (reportedFault)
          controller.abort(new DOMException('worker-sdk: worker connection faulted', 'AbortError'))
        else
          inFlight.add(controller)
        return {
          controller,
          signal: linkSignals(options?.signal, controller.signal),
        }
      }

      return {
        invoke(eventId, request, callOptions) {
          const { controller, signal } = begin(callOptions)
          const call = defineInvoke(context, eventaInvokeEvent(eventId))
          return call(request, { signal }).finally(() => {
            inFlight.delete(controller)
          })
        },

        stream(eventId, request, callOptions) {
          return (async function* iterate() {
            const { controller, signal } = begin(callOptions)
            try {
              const readable = defineStreamInvoke(context, eventaInvokeEvent(eventId))(request, { signal })
              const reader = readable.getReader()
              try {
                while (true) {
                  const { done, value } = await reader.read()
                  if (done)
                    return
                  yield value
                }
              }
              finally {
                // A consumer that stops early must cancel upstream, which sends
                // the abort to the handler and frees whatever it holds.
                await reader.cancel().catch(() => {})
                reader.releaseLock()
              }
            }
            finally {
              inFlight.delete(controller)
            }
          })()
        },

        onFault(listener) {
          faultListeners.add(listener)
          return () => {
            faultListeners.delete(listener)
          }
        },

        close() {
          if (terminated)
            return
          terminated = true
          for (const controller of inFlight)
            controller.abort(new DOMException('worker-sdk: worker connection closed', 'AbortError'))
          inFlight.clear()
          faultListeners.clear()
          worker.terminate()
        },
      }
    },
  }
}
