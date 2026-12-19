import type { SourceDeclaration, SourceRequirement } from './source'
import type { GraphPort, GraphSpec } from './types'

import { describe, expect, it } from 'vitest'

import { createGraphRun, defineNode, GraphNodeRegistry } from './graph'

const streamOut: GraphPort = {
  name: 'out',
  kind: 'number',
  mode: 'recorded',
  delivery: 'stream',
}
const numberIn: GraphPort = { name: 'in', kind: 'number', mode: 'recorded' }

function sourceDefinition(type = 'test.source') {
  return defineNode<{ values: number[] }>({
    type,
    version: 1,
    ports: () => ({
      inputs: [],
      outputs: [streamOut],
    }),
    create: config => ({
      run: async (context) => {
        for (const value of config.values) {
          if (context.signal.aborted)
            return
          await context.emit('out', value)
        }
      },
    }),
  })
}

function doubleDefinition(inputMode: 'recorded' | 'live' = 'recorded') {
  return defineNode({
    type: 'test.double',
    version: 1,
    ports: () => ({
      inputs: [
        { ...numberIn, mode: inputMode },
      ],
      outputs: [
        { ...streamOut },
      ],
    }),
    create: () => ({
      run: async (context, inputs) => {
        for await (const value of inputs.in)
          await context.emit('out', (value as number) * 2)
      },
    }),
  })
}

function passthroughDefinition() {
  return defineNode({
    type: 'test.pass',
    version: 1,
    ports: () => ({
      inputs: [numberIn],
      outputs: [streamOut],
    }),
    create: () => ({
      run: async (context, inputs) => {
        for await (const value of inputs.in)
          await context.emit('out', value)
      },
    }),
  })
}

function registry(): GraphNodeRegistry {
  return new GraphNodeRegistry()
    .register(sourceDefinition())
    .register(doubleDefinition())
    .register(passthroughDefinition())
}

function graph(values: number[]): GraphSpec {
  return {
    nodes: [
      {
        id: 'source',
        type: 'test.source',
        config: { values },
      },
      { id: 'double', type: 'test.double' },
    ],
    edges: [
      {
        from: { node: 'source', port: 'out' },
        to: { node: 'double', port: 'in' },
      },
    ],
    outputs: [
      {
        name: 'out',
        from: { node: 'double', port: 'out' },
      },
    ],
  }
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = []
  for await (const value of iterable)
    values.push(value)
  return values
}

describe('graph validation', () => {
  it('rejects unknown nodes, missing inputs, bad kinds and no outputs', () => {
    expect(() => createGraphRun('bad', {
      nodes: [
        { id: 'nope', type: 'unknown' },
      ],
      edges: [],
      outputs: [],
    }, registry())).toThrow(/Unknown node type/)

    expect(() => createGraphRun('bad', {
      nodes: [
        {
          id: 'source',
          type: 'test.source',
          config: { values: [] },
        },
      ],
      edges: [],
      outputs: [],
    }, registry())).toThrow(/at least one output/)

    expect(() => createGraphRun('bad', {
      nodes: [
        {
          id: 'source',
          type: 'test.source',
          config: {
            values: [1],
          },
        },
        { id: 'pass', type: 'test.pass' },
      ],
      edges: [],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'out' },
        },
      ],
    }, registry())).toThrow(/no producer/)

    expect(() => createGraphRun('bad', {
      nodes: [
        {
          id: 'source',
          type: 'test.source',
          config: {
            values: [1],
          },
        },
      ],
      edges: [],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'missing' },
        },
      ],
    }, registry())).toThrow(/unknown port/)
  })

  it('rejects a kind or mode mismatch before opening any node', () => {
    const textSource = defineNode({
      type: 'test.text',
      version: 1,
      ports: () => ({
        inputs: [],
        outputs: [
          {
            name: 'out',
            kind: 'text',
            mode: 'recorded',
            delivery: 'stream',
          },
        ],
      }),
      create: () => ({
        run: async () => {},
      }),
    })
    const textRegistry = new GraphNodeRegistry().register(textSource).register(doubleDefinition())
    expect(() => createGraphRun('bad', {
      nodes: [
        { id: 'source', type: 'test.text' },
        { id: 'double', type: 'test.double' },
      ],
      edges: [
        {
          from: { node: 'source', port: 'out' },
          to: { node: 'double', port: 'in' },
        },
      ],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'out' },
        },
      ],
    }, textRegistry)).toThrow(/kind mismatch/)

    expect(() => createGraphRun('bad', {
      nodes: [
        {
          id: 'source',
          type: 'test.source',
          config: {
            values: [1],
          },
        },
        { id: 'double', type: 'test.double' },
      ],
      edges: [
        {
          from: { node: 'source', port: 'out' },
          to: { node: 'double', port: 'out' },
        },
      ],
      outputs: [
        {
          name: 'out',
          from: { node: 'double', port: 'out' },
        },
      ],
    }, registry())).toThrow(/unknown port/)

    const liveRegistry = new GraphNodeRegistry().register(sourceDefinition()).register(doubleDefinition('live'))
    expect(() => createGraphRun('bad', {
      nodes: [
        {
          id: 'source',
          type: 'test.source',
          config: {
            values: [1],
          },
        },
        { id: 'double', type: 'test.double' },
      ],
      edges: [
        {
          from: { node: 'source', port: 'out' },
          to: { node: 'double', port: 'in' },
        },
      ],
      outputs: [
        {
          name: 'out',
          from: { node: 'double', port: 'out' },
        },
      ],
    }, liveRegistry)).toThrow(/mode mismatch/)
  })

  it('rejects cycles and drops on result ports', () => {
    const pass = passthroughDefinition()
    const cyclic = new GraphNodeRegistry().register(pass)
    expect(() => createGraphRun('bad', {
      nodes: [
        { id: 'a', type: 'test.pass' },
        { id: 'b', type: 'test.pass' },
      ],
      edges: [
        {
          from: { node: 'a', port: 'out' },
          to: { node: 'b', port: 'in' },
        },
        {
          from: { node: 'b', port: 'out' },
          to: { node: 'a', port: 'in' },
        },
      ],
      outputs: [
        {
          name: 'out',
          from: { node: 'a', port: 'out' },
        },
      ],
    }, cyclic)).toThrow(/feedback loop/)

    const resultSource = defineNode({
      type: 'test.result-source',
      version: 1,
      ports: () => ({
        inputs: [],
        outputs: [
          {
            name: 'out',
            kind: 'number',
            mode: 'recorded',
            delivery: 'result',
          },
        ],
      }),
      create: () => ({
        run: async () => {},
      }),
    })
    const resultRegistry = new GraphNodeRegistry().register(resultSource)
    expect(() => createGraphRun('bad', {
      nodes: [
        { id: 'source', type: 'test.result-source' },
      ],
      edges: [],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'out' },
          overflow: 'drop-oldest',
        },
      ],
    }, resultRegistry)).toThrow(/cannot drop values/)
  })

  it('checks a source declaration against the input requirement before opening anything', () => {
    const source = defineNode<{ declaration: SourceDeclaration }>({
      type: 'test.available-source',
      version: 1,
      ports: config => ({
        inputs: [],
        outputs: [
          {
            name: 'out',
            kind: 'number',
            mode: 'recorded',
            delivery: 'stream',
            provides: config.declaration,
          },
        ],
      }),
      create: () => ({
        run: async (context) => {
          await context.emit('out', 1)
        },
      }),
    })
    const sink = defineNode<{ accepts: SourceRequirement }>({
      type: 'test.source-sink',
      version: 1,
      ports: config => ({
        inputs: [
          { ...numberIn, accepts: config.accepts },
        ],
        outputs: [streamOut],
      }),
      create: () => ({
        run: async (context, inputs) => {
          for await (const value of inputs.in)
            await context.emit('out', value)
        },
      }),
    })
    const testRegistry = new GraphNodeRegistry().register(source).register(sink)
    const declaration: SourceDeclaration = {
      mediaKinds: ['audio'],
      evidence: ['audio'],
      timing: 'recorded',
      limits: { maxDurationMs: 1000 },
    }
    const spec = (accepts: SourceRequirement): GraphSpec => ({
      nodes: [
        {
          id: 'source',
          type: 'test.available-source',
          config: { declaration },
        },
        {
          id: 'sink',
          type: 'test.source-sink',
          config: { accepts },
        },
      ],
      edges: [
        {
          from: { node: 'source', port: 'out' },
          to: { node: 'sink', port: 'in' },
        },
      ],
      outputs: [
        {
          name: 'out',
          from: { node: 'sink', port: 'out' },
        },
      ],
    })

    expect(() => createGraphRun('accepted', spec({
      evidence: ['audio'],
      timing: 'recorded',
      limits: { maxDurationMs: 1000 },
    }), testRegistry)).not.toThrow()
    expect(() => createGraphRun('too long', spec({
      limits: { maxDurationMs: 999 },
    }), testRegistry)).toThrow(/does not meet the requirement/)
    expect(() => createGraphRun('wrong evidence', spec({
      evidence: ['picture'],
    }), testRegistry)).toThrow(/does not meet the requirement/)
  })
})

describe('graph execution', () => {
  it('runs a stream graph and reports completion separately from output end', async () => {
    const run = createGraphRun('ok', graph([1, 2, 3]), registry())
    expect(run.state).toBe('preparing')
    const outcome = run.start()
    await expect(collect(run.open('out'))).resolves.toEqual([2, 4, 6])
    await expect(outcome).resolves.toEqual({ status: 'completed' })
    expect(run.state).toBe('ended')
    expect(() => run.open('missing')).toThrow(/Unknown graph output/)
  })

  it('lets a caller obtain a result without consuming a stream manually', async () => {
    const run = createGraphRun('result', graph([42]), registry())
    const outcome = run.start()
    await expect(run.result<number>('out')).resolves.toBe(84)
    await expect(outcome).resolves.toEqual({ status: 'completed' })
  })

  it('swaps sources without changing the transformation graph', async () => {
    const first = createGraphRun('first', graph([1, 2]), registry())
    const second = createGraphRun('second', graph([10]), registry())
    const firstOutcome = first.start()
    const secondOutcome = second.start()
    await expect(collect(first.open('out'))).resolves.toEqual([2, 4])
    await expect(collect(second.open('out'))).resolves.toEqual([20])
    await expect(firstOutcome).resolves.toEqual({ status: 'completed' })
    await expect(secondOutcome).resolves.toEqual({ status: 'completed' })
  })

  it('blocks production for a slow consumer and retains every value', async () => {
    const spec = graph([1, 2, 3, 4])
    const run = createGraphRun('slow', spec, registry(), { capacity: 2 })
    const outcome = run.start()
    const iterator = run.open('out')[Symbol.asyncIterator]()
    let completed = false
    void outcome.then(() => {
      completed = true
    })
    expect((await iterator.next()).value).toBe(2)
    await Promise.resolve()
    expect(completed).toBe(false)
    const rest: number[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done)
        break
      rest.push(next.value as number)
    }
    expect(rest).toEqual([4, 6, 8])
    await expect(outcome).resolves.toEqual({ status: 'completed' })
  })

  it('drops the oldest buffered value and reports it', async () => {
    const spec: GraphSpec = {
      ...graph([1, 2, 3, 4]),
      outputs: [
        {
          name: 'out',
          from: { node: 'double', port: 'out' },
          overflow: 'drop-oldest',
        },
      ],
    }
    const run = createGraphRun('drop', spec, registry(), { capacity: 2 })
    await expect(run.start()).resolves.toEqual({ status: 'completed' })
    await expect(collect(run.open('out'))).resolves.toEqual([6, 8])
    expect(run.dropped).toHaveLength(2)
    expect(run.dropped[0]).toMatchObject({ target: 'output:out', policy: 'drop-oldest' })
  })

  it('fails the run and ends its outputs when a node throws', async () => {
    const failing = defineNode<{ fail?: boolean }>({
      type: 'test.failing',
      version: 1,
      ports: () => ({
        inputs: [],
        outputs: [streamOut],
      }),
      create: config => ({
        run: async (context) => {
          await context.emit('out', 1)
          if (config.fail)
            throw new Error('boom')
        },
      }),
    })
    const testRegistry = new GraphNodeRegistry().register(failing)
    const run = createGraphRun('fail', {
      nodes: [
        {
          id: 'source',
          type: 'test.failing',
          config: { fail: true },
        },
      ],
      edges: [],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'out' },
        },
      ],
    }, testRegistry)
    const outcome = run.start()
    const iterator = run.open('out')[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ value: 1, done: false })
    await expect(iterator.next()).rejects.toThrow(/boom/)
    await expect(outcome).resolves.toMatchObject({ status: 'failed', message: 'boom', nodeId: 'source' })
  })

  it('stops a running source and releases it when an output consumer detaches', async () => {
    let stopped = false
    const endless = defineNode({
      type: 'test.endless',
      version: 1,
      ports: () => ({
        inputs: [],
        outputs: [streamOut],
      }),
      create: () => ({
        run: async (context) => {
          let value = 0
          while (!context.signal.aborted)
            await context.emit('out', value++)
          stopped = true
        },
      }),
    })
    const testRegistry = new GraphNodeRegistry().register(endless)
    const run = createGraphRun('endless', {
      nodes: [
        { id: 'source', type: 'test.endless' },
      ],
      edges: [],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'out' },
        },
      ],
    }, testRegistry, { capacity: 1 })
    const outcome = run.start()
    const iterator = run.open('out')[Symbol.asyncIterator]()
    await iterator.next()
    await iterator.return?.()
    await expect(outcome).resolves.toEqual({ status: 'stopped' })
    expect(stopped).toBe(true)
  })

  it('stops without a reader and returns the same outcome when stopped twice', async () => {
    const endless = defineNode({
      type: 'test.endless',
      version: 1,
      ports: () => ({
        inputs: [],
        outputs: [streamOut],
      }),
      create: () => ({
        run: async (context) => {
          while (!context.signal.aborted)
            await context.emit('out', 1)
        },
      }),
    })
    const testRegistry = new GraphNodeRegistry().register(endless)
    const run = createGraphRun('stopped', {
      nodes: [
        { id: 'source', type: 'test.endless' },
      ],
      edges: [],
      outputs: [
        {
          name: 'out',
          from: { node: 'source', port: 'out' },
        },
      ],
    }, testRegistry, { capacity: 1 })
    void run.start()
    await Promise.resolve()
    const first = await run.stop()
    const second = await run.stop()
    expect(first).toEqual({ status: 'stopped' })
    expect(second).toBe(first)
  })
})
