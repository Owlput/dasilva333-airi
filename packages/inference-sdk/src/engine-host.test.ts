import type { ServeConnection } from '@proj-airi/worker-sdk/transport/types'

import { defineWorkerContract, streamOp, unaryOp } from '@proj-airi/worker-sdk/contract'
import { createInMemoryTransport } from '@proj-airi/worker-sdk/transport/in-memory'
import { describe, expect, it } from 'vitest'

import { bindEngineContractClient, createEngineContractClient, serveInferenceEngine } from './engine-host'

/**
 * A stand-in engine contract: one unary op and one stream op, which is all an
 * inference engine needs (an answer, or events). The point of this suite is not
 * the shape — `worker-sdk` covers that — but that an engine reaches it through
 * this seam without naming a transport.
 */
const seamContract = defineWorkerContract({
  kind: 'seam-test',
  ops: {
    ping: unaryOp<string, string>(),
    count: streamOp<number, number>(),
  },
})

function serve(connection: ServeConnection): void {
  serveInferenceEngine(seamContract, {
    ping: async request => `pong:${request}`,
    async* count(request, context) {
      for (let index = 0; index < request; index++) {
        if (context.signal.aborted)
          return
        yield index
      }
    },
  }, connection)
}

function connect() {
  const transport = createInMemoryTransport(serve)
  const client = createEngineContractClient({ contract: seamContract, kind: 'needle', transport })
  return { client, transport }
}

/**
 * A `Worker` stand-in that records what was done to it. Only used to prove the
 * bound path stays hands-off; nothing here speaks Eventa.
 */
function fakeWorker() {
  const calls = { postMessage: 0, terminate: 0 }
  const worker = {
    postMessage: () => {
      calls.postMessage++
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    terminate: () => {
      calls.terminate++
    },
  }
  return { calls, worker: worker as unknown as Worker }
}

describe('engine host seam', () => {
  it('answers a unary operation without the engine seeing a Worker', async () => {
    const { client } = connect()

    await expect(client.ping('hello')).resolves.toBe('pong:hello')
  })

  it('streams an operation as an async iterable', async () => {
    const { client } = connect()

    const seen: number[] = []
    for await (const value of client.count(3))
      seen.push(value)

    expect(seen).toEqual([0, 1, 2])
  })

  it('does not spawn until the first call', async () => {
    const { client, transport } = connect()
    expect(transport.spawnCount).toBe(0)

    await client.ping('go')

    expect(transport.spawnCount).toBe(1)
  })

  it('carries a caller abort to the handler, which stops at its next step', async () => {
    const { client } = connect()
    const controller = new AbortController()

    const seen: number[] = []
    await expect((async () => {
      for await (const value of client.count(100, { signal: controller.signal })) {
        seen.push(value)
        if (seen.length === 2)
          controller.abort()
      }
    })()).rejects.toThrow()

    // The stream ended because it was cancelled, not because it produced 100.
    expect(seen).toEqual([0, 1])
  })

  it('refuses a bound client that asks for its own respawn', () => {
    const { worker } = fakeWorker()

    // Two respawn policies on one handle means two workers, so the option is
    // refused instead of silently ignored.
    expect(() => bindEngineContractClient({ worker, contract: seamContract, restart: { attempts: 1 } }))
      .toThrow(/cannot restart/)
  })

  it('binds to a handle it does not own without touching it', () => {
    const { calls, worker } = fakeWorker()

    bindEngineContractClient({ worker, contract: seamContract })

    // Binding is lazy and hands-off: spawning and terminating belong to the
    // owner of the handle (a `GpuWorkerHost`).
    expect(calls.postMessage).toBe(0)
    expect(calls.terminate).toBe(0)
  })
})
