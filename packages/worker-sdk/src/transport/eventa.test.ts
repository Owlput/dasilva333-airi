/**
 * The Eventa transport, exercised end to end.
 *
 * Both halves run in this process, so the wire is real: the module under test is
 * `@moeru/eventa/adapters/webworkers` on the main side and
 * `.../webworkers/worker` on the worker side, wired to each other by a pair of
 * objects exposing exactly the four members each adapter touches. Delivery is
 * deferred by a microtask, like a real `postMessage`.
 *
 * What this proves that the in-memory suites cannot: the invoke/stream plumbing
 * still delivers, aborts and cancels correctly once a genuine Eventa adapter is
 * underneath the seam.
 */

import type { WorkerClientOptions } from '../client'
import type { ClientTransport } from './types'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createWorkerClient } from '../client'
import { defineWorkerContract, streamOp, unaryOp } from '../contract'
import { WorkerFaultError } from '../faults'
import { serveWorker } from '../serve'
import { createEventaClientTransport } from './eventa-main'
import { createEventaServeConnection } from './eventa-worker'

const contract = defineWorkerContract({
  kind: 'search',
  ops: {
    index: unaryOp<{ documents: string[] }, number>(),
    hang: unaryOp<void, never>(),
    watch: streamOp<{ to: number }, number>(),
  },
})

/**
 * A main-thread `Worker` and the worker global it talks to, wired to each
 * other. `terminate` marks the pair dead so nothing is delivered afterwards.
 */
function createWorkerPair() {
  let terminated = false

  const workerScope = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
    postMessage: (_data: unknown): void => {},
  }

  const mainScope = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
    onmessageerror: null as ((event: unknown) => void) | null,
    terminate: vi.fn(() => {
      terminated = true
    }),
    postMessage: (_data: unknown): void => {},
  }

  // Wire the two halves only once both exist, so neither has to reference the
  // other before it is defined.
  workerScope.postMessage = (data: unknown) => {
    queueMicrotask(() => {
      if (!terminated)
        mainScope.onmessage?.({ data })
    })
  }
  mainScope.postMessage = (data: unknown) => {
    queueMicrotask(() => {
      if (!terminated)
        workerScope.onmessage?.({ data })
    })
  }

  return {
    mainScope,
    workerScope,
    terminate: () => mainScope.terminate(),
  }
}

interface HarnessOptions {
  ops?: Record<string, unknown>
  client?: Partial<WorkerClientOptions<typeof contract>>
}

function harness(options: HarnessOptions = {}) {
  const pairs: Array<ReturnType<typeof createWorkerPair>> = []

  const runtime = {
    contract,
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

  const transport: ClientTransport = createEventaClientTransport({
    createWorker() {
      const pair = createWorkerPair()
      pairs.push(pair)
      // The worker boots here: its global scope is the only one in this process,
      // so each pair takes it over while it is the live worker.
      vi.stubGlobal('self', pair.workerScope)
      serveWorker(runtime as never, createEventaServeConnection({ messagePort: pair.workerScope as never }))
      return pair.mainScope
    },
  })

  return {
    transport,
    pairs,
    client: createWorkerClient({ contract, transport, ...options.client }),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('eventa transport', () => {
  it('carries a unary call and the primed capability list', async () => {
    const { client } = harness()

    await expect(client.ready()).resolves.toEqual({
      kind: 'search',
      ops: ['hang', 'index', 'watch'],
    })
    await expect(client.index({
      documents: ['a', 'b', 'c'],
    })).resolves.toBe(3)
  })

  it('carries a stream in order', async () => {
    const { client } = harness()

    const received: number[] = []
    for await (const chunk of client.watch({ to: 3 }))
      received.push(chunk)

    expect(received).toEqual([1, 2, 3])
  })

  it('reports a worker error as a fault, rejecting calls that were in flight', async () => {
    const onFatal = vi.fn()
    const { client, pairs } = harness({
      client: { onFatal },
    })

    const inFlight = client.hang()
    await vi.waitFor(() => expect(client.state).toBe('ready'))

    pairs[0].mainScope.onerror?.(new Error('WebGPU device lost'))

    const failure = await inFlight.then(() => null, (error: unknown) => error)

    expect(failure).toBeInstanceOf(WorkerFaultError)
    expect((failure as WorkerFaultError).message).toContain('WebGPU device lost')
    expect(client.state).toBe('failed')
    expect(onFatal).toHaveBeenCalledTimes(1)
  })

  it('cancels the handler when the consumer stops reading a stream', async () => {
    let sawAbort = false
    const { client } = harness({
      ops: {
        async* watch(request: { to: number }, context: { signal: AbortSignal }) {
          yield 1
          await new Promise<void>((resolve) => {
            context.signal.addEventListener('abort', () => {
              sawAbort = true
              resolve()
            }, { once: true })
          })
          yield request.to
        },
      },
    })

    const iterator = client.watch({ to: 9 })[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 1 })
    await iterator.return?.(undefined)

    await vi.waitFor(() => expect(sawAbort).toBe(true))
  })

  it('terminates the underlying worker on close', async () => {
    const { client, pairs } = harness()

    await client.ready()
    client.terminate()

    expect(pairs[0].mainScope.terminate).toHaveBeenCalledTimes(1)
  })
})
