/**
 * The serve shell's own policy: boot validation, the prime handshake, and the
 * guarantee that a failure leaves as a clone-safe plain object.
 *
 * These run over the in-memory transport on purpose — the shell must not depend
 * on any particular wire, and testing it over one would hide that.
 */

import type { WorkerRuntime } from './serve'
import type { ServeConnection } from './transport/types'

import { describe, expect, it, vi } from 'vitest'

import { defineWorkerContract, opEventId, PRIME_EVENT_ID, streamOp, unaryOp } from './contract'
import { serveWorker } from './serve'
import { createInMemoryTransport } from './transport/in-memory'

const contract = defineWorkerContract({
  kind: 'search',
  ops: {
    index: unaryOp<{ documents: string[] }, number>(),
    snapshot: unaryOp<void, { size: number }>(),
    count: streamOp<{ to: number }, number>(),
  },
})

/** A connection that goes nowhere — enough to exercise boot validation. */
const noopConnection: ServeConnection = {
  handle: () => () => {},
  handleStream: () => () => {},
  close: () => {},
}

function runtimeWith(
  ops: Partial<WorkerRuntime<typeof contract>['ops']>,
  prime?: WorkerRuntime<typeof contract>['prime'],
): WorkerRuntime<typeof contract> {
  const complete = {
    index: async ({ documents }: { documents: string[] }) => documents.length,
    snapshot: async () => ({ size: 0 }),
    async* count({ to }: { to: number }) {
      for (let i = 1; i <= to; i++)
        yield i
    },
    ...ops,
  }
  return { contract, ops: complete, prime }
}

describe('serveWorker', () => {
  describe('boot validation', () => {
    it('refuses to serve when a declared operation has no handler', () => {
      expect(() => serveWorker({
        contract,
        ops: {
          index: async () => 0,
        },
      } as never, noopConnection))
        .toThrow(/declares count, snapshot but the runtime has no handler/)
    })

    it('refuses handlers that the contract does not declare', () => {
      const runtime = runtimeWith({
        extra: () => 1,
      } as never)

      expect(() => serveWorker(runtime, noopConnection))
        .toThrow(/handlers the contract does not declare: extra/)
    })
  })

  describe('prime', () => {
    it('reports a sorted capability list and runs the prime hook once', async () => {
      const prime = vi.fn()
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({}, prime), connection))
      const connection = transport.connect()

      const first = await connection.invoke(PRIME_EVENT_ID, { kind: 'search' })
      const second = await connection.invoke(PRIME_EVENT_ID, { kind: 'search' })

      expect(first).toEqual({
        kind: 'search',
        ops: ['count', 'index', 'snapshot'],
      })
      expect(second).toEqual(first)
      expect(prime).toHaveBeenCalledTimes(1)
    })

    it('hands the client config to the prime hook', async () => {
      const prime = vi.fn()
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({}, prime), connection))

      await transport.connect().invoke(PRIME_EVENT_ID, {
        kind: 'search',
        config: { device: 'webgpu' },
      })

      expect(prime).toHaveBeenCalledWith({
        config: { device: 'webgpu' },
      })
    })

    it('rejects a handshake aimed at a different kind of worker', async () => {
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({}), connection))

      await expect(transport.connect().invoke(PRIME_EVENT_ID, { kind: 'kokoro' }))
        .rejects
        .toMatchObject({
          message: expect.stringContaining('this worker serves "search", not "kokoro"'),
        })
    })

    it('does not cache a failed prime, so the next handshake retries', async () => {
      let attempts = 0
      const prime = vi.fn(() => {
        attempts += 1
        if (attempts === 1)
          throw new Error('warmup failed')
      })
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({}, prime), connection))
      const connection = transport.connect()

      await expect(connection.invoke(PRIME_EVENT_ID, { kind: 'search' }))
        .rejects
        .toEqual({ name: 'Error', message: 'warmup failed' })
      await expect(connection.invoke(PRIME_EVENT_ID, { kind: 'search' }))
        .resolves
        .toEqual({
          kind: 'search',
          ops: ['count', 'index', 'snapshot'],
        })
      expect(attempts).toBe(2)
    })
  })

  describe('faults', () => {
    it('sends a handler failure across as a plain fault, never as an Error', async () => {
      const failure = Object.assign(new Error('index exploded'), { name: 'EngineError' })
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({
          index: (() => {
            throw failure
          }) as never,
        }), connection))

      const received = await transport
        .connect()
        .invoke(opEventId('search', 'index'), { documents: [] })
        .then(() => null, (error: unknown) => error)

      // The reason this matters: engine errors such as GPUPipelineError do not
      // survive structuredClone, so nothing may cross the wire as an Error.
      expect(received).not.toBeInstanceOf(Error)
      expect(received).toEqual({ name: 'EngineError', message: 'index exploded' })
      expect(structuredClone(received)).toEqual(received)
    })

    it('streams until the handler throws, then faults', async () => {
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({
          async* count() {
            yield 1
            yield 2
            throw new Error('ran out of numbers')
          },
        }), connection))

      const received: number[] = []
      const failure = await (async () => {
        try {
          for await (const chunk of transport.connect().stream(opEventId('search', 'count'), { to: 9 }))
            received.push(chunk as number)
          return null
        }
        catch (error) {
          return error
        }
      })()

      expect(received).toEqual([1, 2])
      expect(failure).toEqual({ name: 'Error', message: 'ran out of numbers' })
    })
  })

  describe('cancellation', () => {
    it('aborts the handler when the consumer stops reading', async () => {
      let sawAbort = false
      const transport = createInMemoryTransport(connection =>
        serveWorker(runtimeWith({
          async* count(_request: unknown, context: { signal: AbortSignal }) {
            try {
              while (true) {
                // Real work takes time; a cancellation that lands mid-item has
                // to be noticed rather than swallowed.
                await new Promise(resolve => setTimeout(resolve, 1))
                yield 1
              }
            }
            finally {
              sawAbort = context.signal.aborted
            }
          },
        }) as never, connection))

      // Take one item and stop: the consumer walking away is what must reach
      // the handler, not the end of the sequence.
      const iterator = transport.connect().stream(opEventId('search', 'count'), { to: 5 })[Symbol.asyncIterator]()
      await expect(iterator.next()).resolves.toEqual({ done: false, value: 1 })
      await iterator.return?.(undefined)

      // Cancelling the stream must tell the handler, not leave it running.
      await vi.waitFor(() => expect(sawAbort).toBe(true))
    })
  })

  describe('dispose', () => {
    it('unregisters every handler', async () => {
      let served: ReturnType<typeof serveWorker> | null = null
      const transport = createInMemoryTransport((connection) => {
        served = serveWorker(runtimeWith({}), connection)
      })
      const connection = transport.connect()

      await expect(connection.invoke(opEventId('search', 'snapshot'), undefined)).resolves.toEqual({ size: 0 })

      served!.dispose()

      await expect(connection.invoke(opEventId('search', 'snapshot'), undefined))
        .rejects
        .toThrow(/no handler/)
    })
  })
})
