/**
 * The stack, composed: contract + serve shell + client + transport.
 *
 * The unit suites each stub their neighbour. Here nothing is stubbed except the
 * thread boundary — the runtime is a real object with real state, served by the
 * real shell, reached through the real client, over a real transport
 * implementation. That is the only way to see the things that only exist at the
 * seams: that the primed config actually reaches the runtime, that a cancelled
 * stream stops the work instead of orphaning it, and that a restart deliberately
 * does not* preserve worker state.
 */

import { describe, expect, it, vi } from 'vitest'

import { createWorkerClient } from './client'
import { defineWorkerContract, streamOp, unaryOp } from './contract'
import { WorkerFaultError } from './faults'
import { serveWorker } from './serve'
import { createInMemoryTransport } from './transport/in-memory'

const indexContract = defineWorkerContract({
  kind: 'doc-index',
  ops: {
    add: unaryOp<{ documents: string[] }, number>(),
    search: unaryOp<{ text: string, limit: number }, string[]>(),
    size: unaryOp<void, number>(),
    reindex: streamOp<{ documents: string[] }, { indexed: number, total: number }>(),
  },
})

/**
 * One worker's worth of state. Built fresh per spawn, so a restart test can see
 * for itself that a replaced worker comes up empty.
 */
function createRuntime() {
  const documents: string[] = []
  let device = 'unprimed'
  const prime = vi.fn(({ config }: { config: unknown }) => {
    device = (config as { device?: string } | undefined)?.device ?? 'cpu'
  })

  const runtime = {
    contract: indexContract,
    prime,
    ops: {
      add({ documents: incoming }: { documents: string[] }) {
        documents.push(...incoming)
        return documents.length
      },
      search({ text, limit }: { text: string, limit: number }) {
        return documents.filter(document => document.includes(text)).slice(0, limit)
      },
      size() {
        return documents.length
      },
      async* reindex({ documents: incoming }: { documents: string[] }, context: { signal: AbortSignal }) {
        for (let i = 0; i < incoming.length; i++) {
          if (context.signal.aborted)
            return
          // A turn of the event loop per document: real work takes time, and a
          // cancellation that arrives mid-item must be noticed.
          await new Promise(resolve => setTimeout(resolve, 1))
          yield { indexed: i + 1, total: incoming.length }
        }
      },
    },
  }

  return {
    runtime,
    device: () => device,
    prime,
  }
}

function createStack() {
  let current = createRuntime()
  const transport = createInMemoryTransport(connection => serveWorker(current.runtime as never, connection))
  const client = createWorkerClient({
    contract: indexContract,
    transport,
    primeConfig: { device: 'webgpu' },
    restart: { attempts: 1, backoffMs: 5 },
  })

  return {
    client,
    transport,
    current: () => current,
    /** Simulate the worker process being replaced, losing everything it held. */
    replaceRuntime: () => {
      current = createRuntime()
    },
  }
}

describe('worker stack', () => {
  it('hands the primed configuration to the runtime before the first request', async () => {
    const stack = createStack()

    await stack.client.ready()

    expect(stack.current().device()).toBe('webgpu')
    expect(stack.current().prime).toHaveBeenCalledWith({
      config: { device: 'webgpu' },
    })
  })

  it('indexes, searches and reports its size through one client', async () => {
    const stack = createStack()

    await expect(stack.client.add({
      documents: ['alpha', 'beta', 'alphabet'],
    })).resolves.toBe(3)
    await expect(stack.client.search({ text: 'alpha', limit: 10 })).resolves.toEqual(['alpha', 'alphabet'])
    await expect(stack.client.search({ text: 'alpha', limit: 1 })).resolves.toEqual(['alpha'])
    // No request at all: a `void`-request operation is callable with no arguments.
    await expect(stack.client.size()).resolves.toBe(3)
  })

  it('stops the work when a stream is cancelled mid-way', async () => {
    const stack = createStack()

    const seen: number[] = []
    for await (const progress of stack.client.reindex({
      documents: ['a', 'b', 'c', 'd', 'e'],
    })) {
      seen.push(progress.indexed)
      if (seen.length === 2)
        break
    }

    expect(seen).toEqual([1, 2])

    // Give the worker a chance to keep going if cancellation did not land, then
    // prove the next stream is unaffected.
    await new Promise(resolve => setTimeout(resolve, 20))
    const after: number[] = []
    for await (const progress of stack.client.reindex({
      documents: ['x', 'y'],
    }))
      after.push(progress.indexed)
    expect(after).toEqual([1, 2])
  })

  it('brings a replaced worker up empty, and says so rather than pretending', async () => {
    const stack = createStack()

    await stack.client.add({
      documents: ['remembered'],
    })
    await expect(stack.client.size()).resolves.toBe(1)

    stack.replaceRuntime()
    stack.transport.crash()

    await vi.waitFor(() => expect(stack.client.state).toBe('ready'))

    // A restart is a new worker, not a restored one: state it held is gone, and
    // the client does not quietly replay the requests that built it.
    await expect(stack.client.size()).resolves.toBe(0)
    expect(stack.current().prime).toHaveBeenCalledTimes(1)
    expect(stack.current().device()).toBe('webgpu')
  })

  it('surfaces an engine failure as a worker fault with the engine name intact', async () => {
    const stack = createStack()
    await stack.client.ready()

    stack.replaceRuntime()
    ;(stack.current().runtime.ops as Record<string, unknown>).search = () => {
      throw Object.assign(new Error('index corrupted'), { name: 'IndexCorruptError' })
    }
    stack.transport.crash()
    await vi.waitFor(() => expect(stack.client.state).toBe('ready'))

    const failure = await stack.client.search({ text: 'x', limit: 1 }).then(() => null, (error: unknown) => error)

    expect(failure).toBeInstanceOf(WorkerFaultError)
    expect((failure as WorkerFaultError).name).toBe('IndexCorruptError')
    expect((failure as WorkerFaultError).message).toBe('index corrupted')
  })
})
