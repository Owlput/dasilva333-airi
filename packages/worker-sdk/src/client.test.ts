/**
 * The client's lifecycle: lazy spawn, single-flight prime, the capability gate,
 * fault propagation and the restart policy.
 *
 * Everything runs on the in-memory transport, so a "worker" here is a real
 * `serveWorker` in the same thread. That keeps the assertions about *this*
 * layer's behaviour honest: a fault is a fault because the transport reported
 * one, not because a mock said so.
 */

import type { WorkerClientOptions } from './client'

import { describe, expect, it, vi } from 'vitest'

import { createWorkerClient } from './client'
import { defineWorkerContract, PRIME_EVENT_ID, streamOp, unaryOp } from './contract'
import { WorkerFaultError } from './faults'
import { serveWorker } from './serve'
import { createInMemoryTransport } from './transport/in-memory'

const contract = defineWorkerContract({
  kind: 'search',
  ops: {
    index: unaryOp<{ documents: string[] }, number>(),
    hang: unaryOp<void, never>(),
    watch: streamOp<{ to: number }, number>(),
  },
})

interface SetupOptions {
  prime?: () => void | Promise<void>
  /** Replace one operation's handler. */
  ops?: Record<string, unknown>
  client?: Partial<WorkerClientOptions<typeof contract>>
}

function setup(options: SetupOptions = {}) {
  const prime = vi.fn(options.prime)
  const runtime = {
    contract,
    prime,
    ops: {
      index: async ({ documents }: { documents: string[] }) => documents.length,
      hang: () => new Promise<never>(() => {}),
      async* watch({ to }: { to: number }) {
        for (let i = 1; i <= to; i++)
          yield i
      },
      ...options.ops,
    },
  }

  const transport = createInMemoryTransport(connection => serveWorker(runtime as never, connection))
  const client = createWorkerClient({ contract, transport, ...options.client })

  return { client, transport, prime }
}

describe('createWorkerClient', () => {
  describe('spawn and prime', () => {
    it('spawns nothing until it is asked to', async () => {
      const { client, transport } = setup()

      expect(transport.spawnCount).toBe(0)

      await client.ready()

      expect(transport.spawnCount).toBe(1)
      expect(client.state).toBe('ready')
      expect(client.capabilities).toEqual({
        kind: 'search',
        ops: ['hang', 'index', 'watch'],
      })
    })

    it('primes once, however many callers ask at the same time', async () => {
      const { client, prime } = setup()

      await Promise.all([
        client.ready(),
        client.ready(),
        client.index({ documents: [] }),
      ])

      expect(prime).toHaveBeenCalledTimes(1)
    })

    it('makes a call issued before the handshake finishes wait for it', async () => {
      const order: string[] = []
      let releasePrime: () => void = () => {}
      const gate = new Promise<void>((resolve) => {
        releasePrime = resolve
      })

      const { client } = setup({
        prime: async () => {
          order.push('prime:start')
          await gate
          order.push('prime:done')
        },
        ops: {
          index: async ({ documents }: { documents: string[] }) => {
            order.push('index')
            return documents.length
          },
        },
      })

      const pending = client.index({
        documents: ['a', 'b'],
      })
      await vi.waitFor(() => expect(order).toEqual(['prime:start']))

      releasePrime()

      await expect(pending).resolves.toBe(2)
      expect(order).toEqual(['prime:start', 'prime:done', 'index'])
    })

    it('fails the handshake faster than a wedged worker would answer', async () => {
      const transport = createInMemoryTransport((connection) => {
        connection.handle(PRIME_EVENT_ID, () => new Promise(() => {}))
      })
      const client = createWorkerClient({ contract, transport, primeTimeoutMs: 20 })

      await expect(client.ready()).rejects.toThrow(/prime handshake timed out/)
    })

    it('rejects a handshake that answers with the wrong worker kind', async () => {
      const transport = createInMemoryTransport((connection) => {
        connection.handle(PRIME_EVENT_ID, () => ({
          kind: 'kokoro',
          ops: ['index'],
        }))
      })
      const client = createWorkerClient({ contract, transport })

      await expect(client.ready()).rejects.toThrow(/expected a worker of kind "search", got "kokoro"/)
    })

    it('rejects a handshake that answers with something that is not a report', async () => {
      const transport = createInMemoryTransport((connection) => {
        connection.handle(PRIME_EVENT_ID, () => 'ready!')
      })
      const client = createWorkerClient({ contract, transport })

      await expect(client.ready()).rejects.toThrow(/prime answered with string/)
    })
  })

  describe('the capability gate', () => {
    it('fails a call for an operation the worker does not advertise, without invoking it', async () => {
      // A worker built from an older contract: same kind, fewer operations.
      const older = defineWorkerContract({
        kind: 'search',
        ops: {
          index: unaryOp<{ documents: string[] }, number>(),
        },
      })
      const transport = createInMemoryTransport((connection) => {
        serveWorker({
          contract: older,
          ops: {
            index: async () => 0,
          },
        }, connection)
      })
      const client = createWorkerClient({ contract, transport })

      await expect(client.hang()).rejects.toThrow(/does not serve "hang"/)

      const streaming = client.watch({ to: 1 })[Symbol.asyncIterator]()
      await expect(streaming.next()).rejects.toThrow(/does not serve "watch"/)
    })
  })

  describe('faults', () => {
    it('turns a crash into a rejection on in-flight calls and reports it once', async () => {
      const onFatal = vi.fn()
      const { client, transport } = setup({
        client: { onFatal },
      })

      const inFlight = client.hang()
      await vi.waitFor(() => expect(client.state).toBe('ready'))

      transport.crash()

      const failure = await inFlight.then(() => null, (error: unknown) => error)

      expect(failure).toBeInstanceOf(WorkerFaultError)
      expect((failure as WorkerFaultError).message).toMatch(/simulated worker crash/)
      expect(onFatal).toHaveBeenCalledTimes(1)
      expect(client.state).toBe('failed')
      expect(client.lastFault?.message).toMatch(/simulated worker crash/)
    })

    it('does not replay a request that was in flight when the worker died', async () => {
      let calls = 0
      const { client, transport } = setup({
        client: {
          restart: { attempts: 1, backoffMs: 5 },
        },
        ops: {
          index: () => {
            calls += 1
            return new Promise<never>(() => {})
          },
        },
      })

      const inFlight = client.index({ documents: [] })
      await vi.waitFor(() => expect(client.state).toBe('ready'))
      await Promise.resolve()

      transport.crash()
      await expect(inFlight).rejects.toBeInstanceOf(WorkerFaultError)

      await vi.waitFor(() => expect(client.state).toBe('ready'))

      // The call failed rather than being silently re-run: replaying a
      // generation with side effects is worse than failing it.
      expect(calls).toBe(1)
    })
  })

  describe('restart', () => {
    it('replaces a dead worker and re-primes it without a caller noticing', async () => {
      const { client, transport, prime } = setup({
        client: {
          restart: { attempts: 1, backoffMs: 5 },
        },
      })

      await client.ready()
      expect(prime).toHaveBeenCalledTimes(1)

      transport.crash()

      await vi.waitFor(() => expect(transport.spawnCount).toBe(2))
      await vi.waitFor(() => expect(client.state).toBe('ready'))

      expect(prime).toHaveBeenCalledTimes(2)
      await expect(client.index({
        documents: ['a', 'b', 'c'],
      })).resolves.toBe(3)
    })

    it('gives up when the replacement cannot come up either', async () => {
      const onFatal = vi.fn()
      let primes = 0
      const { client, transport } = setup({
        prime: () => {
          primes += 1
          if (primes > 1)
            throw new Error('warmup failed')
        },
        client: {
          restart: { attempts: 1, backoffMs: 5 },
          onFatal,
        },
      })

      await client.ready()
      transport.crash()

      await vi.waitFor(() => expect(onFatal).toHaveBeenCalledTimes(1))

      expect(transport.spawnCount).toBe(2)
      await expect(client.ready()).rejects.toBeInstanceOf(WorkerFaultError)
    })

    it('counts restarts as consecutive: a worker that recovers gets a fresh budget', async () => {
      const { client, transport } = setup({
        client: {
          restart: { attempts: 1, backoffMs: 5 },
        },
      })

      await client.ready()

      transport.crash()
      await vi.waitFor(() => expect(transport.spawnCount).toBe(2))
      await vi.waitFor(() => expect(client.state).toBe('ready'))

      transport.crash()
      await vi.waitFor(() => expect(transport.spawnCount).toBe(3))
      await vi.waitFor(() => expect(client.state).toBe('ready'))

      await expect(client.index({
        documents: ['a'],
      })).resolves.toBe(1)
    })
  })

  describe('cancellation', () => {
    it('surfaces a caller abort as cancellation, not as a worker fault', async () => {
      const { client } = setup()

      const controller = new AbortController()
      const inFlight = client.hang(undefined, { signal: controller.signal })
      await vi.waitFor(() => expect(client.state).toBe('ready'))

      controller.abort()

      const failure = await inFlight.then(() => null, (error: unknown) => error)

      expect(failure).not.toBeInstanceOf(WorkerFaultError)
      expect((failure as Error).name).toBe('AbortError')
      // The worker is untouched: cancellation is not a fault.
      expect(client.state).toBe('ready')
    })
  })

  describe('terminate', () => {
    it('closes the worker and refuses further work', async () => {
      const { client } = setup()

      await client.ready()
      client.terminate()

      expect(client.state).toBe('closed')
      expect(client.capabilities).toBeNull()
      await expect(client.index({ documents: [] })).rejects.toThrow(/client terminated/)
    })
  })
})
