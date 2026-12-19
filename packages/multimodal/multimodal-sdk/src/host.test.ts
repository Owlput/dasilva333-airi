import type { SourceConnection } from './source'
import type { AudioMediaAsset, GraphSpec, MediaAsset } from './types'

import { describe, expect, it } from 'vitest'

import { defineNode } from './graph'
import { createMediaHost } from './host'

function audioAsset(host: ReturnType<typeof createMediaHost>, durationMs = 500): AudioMediaAsset {
  return host.registerAsset({
    kind: 'audio',
    bytes: new Blob([
      new Uint8Array(20),
    ], { type: 'audio/wav' }),
    mediaType: 'audio/wav',
    info: {
      sampleRate: 48000,
      channels: 1,
      durationMs,
      format: 'wav',
    },
    coverage: [
      { startMs: 0, endMs: durationMs },
    ],
    derivation: { operation: 'import' },
  }) as AudioMediaAsset
}

describe('media host', () => {
  it('owns runtime-scoped immutable assets', () => {
    const host = createMediaHost({ id: 'test' })
    const original = audioAsset(host)
    expect(original.originId).toBe(original.id)
    expect(host.getAsset(original.id)).toBe(original)
    expect(Object.isFrozen(original)).toBe(true)
    expect(host.hasAsset('missing')).toBe(false)
    expect(() => host.getAsset('missing')).toThrow(/Unknown asset/)
  })

  it('rejects a parent that this host does not own', () => {
    const host = createMediaHost()
    expect(() => host.registerAsset({
      kind: 'audio',
      bytes: new Blob(),
      mediaType: 'audio/wav',
      info: {
        sampleRate: 16000,
        channels: 1,
        durationMs: 0,
        format: 'wav',
      },
      parentId: 'another-host:asset:1',
    })).toThrow(/Unknown parent asset/)
  })

  it('lists currently available sources with their declarations', () => {
    const host = createMediaHost({ id: 'sources' })
    const audio = audioAsset(host)
    expect(host.availableSources()).toEqual([
      {
        id: audio.id,
        label: 'audio · audio/wav',
        kind: 'audio',
        declaration: expect.objectContaining({
          mediaKinds: ['audio'],
          evidence: ['audio'],
          timing: 'recorded',
          limits: expect.objectContaining({ maxDurationMs: 500, maxBytes: audio.bytes.size }),
        }),
      },
    ])
    expect(host.sourcesFor({
      evidence: ['audio'],
      timing: 'recorded',
      limits: { maxDurationMs: 500 },
    })).toHaveLength(1)
    expect(host.sourcesFor({
      evidence: ['audio'],
      timing: 'recorded',
      limits: { maxDurationMs: 499 },
    })).toHaveLength(0)
    expect(host.sourcesFor({
      evidence: ['audio'],
      timing: 'live',
    })).toHaveLength(0)
  })

  it('binds an available source at run start without changing the graph', async () => {
    const host = createMediaHost()
    const first = audioAsset(host)
    const second = audioAsset(host)
    const graph: GraphSpec = {
      nodes: [
        {
          id: 'input',
          type: 'source.input',
          config: {
            accepts: {
              evidence: ['audio'],
              timing: 'recorded',
              limits: { maxDurationMs: 500 },
            },
          },
        },
      ],
      edges: [],
      outputs: [
        {
          name: 'source',
          from: { node: 'input', port: 'out' },
        },
      ],
    }
    const before = JSON.stringify(graph)

    for (const source of [first, second]) {
      const run = host.startGraph(graph, {
        sources: { input: source.id },
      })
      expect((await run.result<MediaAsset>('source')).id).toBe(source.id)
      await expect(run.outcome).resolves.toEqual({ status: 'completed' })
    }
    expect(JSON.stringify(graph)).toBe(before)

    expect(() => host.startGraph(graph)).toThrow(/has no bound source/)
    const tooLong = {
      ...graph,
      nodes: graph.nodes.map(node => node.id === 'input'
        ? {
            ...node,
            config: {
              accepts: {
                evidence: ['audio'],
                timing: 'recorded',
                limits: { maxDurationMs: 499 },
              },
            },
          }
        : node),
    }
    expect(() => host.startGraph(tooLong, {
      sources: { input: first.id },
    }))
      .toThrow(/does not meet the requirement/)
  })

  it('streams a registered source connection and closes it when the run stops', async () => {
    const host = createMediaHost()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let closed = 0
    const source: SourceConnection = {
      id: 'microphone:1',
      label: 'microphone · Built-in microphone',
      kind: 'audio',
      declaration: {
        mediaKinds: ['audio'],
        evidence: ['audio'],
        timing: 'live',
      },
      async open() {
        return {
          close: async () => {
            closed++
            release()
          },
          values: (async function* () {
            yield 'first'
            await gate
            yield 'late'
          })(),
        }
      },
    }
    host.registerSource(source)
    expect(host.availableSources()).toContainEqual({
      id: source.id,
      label: source.label,
      kind: 'audio',
      declaration: source.declaration,
    })

    const run = host.startGraph({
      nodes: [
        {
          id: 'input',
          type: 'source.input',
          config: {
            accepts: {
              evidence: ['audio'],
              timing: 'live',
            },
          },
        },
      ],
      edges: [],
      outputs: [
        {
          name: 'audio',
          from: { node: 'input', port: 'out' },
        },
      ],
    }, {
      sources: { input: source.id },
    })

    const iterator = run.open('audio')[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ value: 'first', done: false })
    await run.stop()
    await expect(iterator.next()).rejects.toMatchObject({ code: 'aborted' })
    await expect(run.outcome).resolves.toEqual({ status: 'stopped' })
    expect(closed).toBe(1)
  })

  it('runs nodes registered outside the SDK', async () => {
    const host = createMediaHost()
    const original = audioAsset(host)
    host.registerNode(defineNode<{ label: string }>({
      type: 'test.label',
      version: 1,
      ports: () => ({
        inputs: [
          { name: 'in', kind: 'audio', mode: 'recorded' },
        ],
        outputs: [
          {
            name: 'out',
            kind: 'tagged',
            mode: 'recorded',
            delivery: 'result',
          },
        ],
      }),
      create: config => ({
        run: async (context, inputs) => {
          for await (const value of inputs.in)
            await context.emit('out', { label: config.label, value })
        },
      }),
    }))
    const run = host.startGraph({
      nodes: [
        {
          id: 'source',
          type: 'source.input',
          config: {
            accepts: {
              evidence: ['audio'],
              timing: 'recorded',
            },
          },
        },
        {
          id: 'label',
          type: 'test.label',
          config: { label: 'mic' },
        },
      ],
      edges: [
        {
          from: { node: 'source', port: 'out' },
          to: { node: 'label', port: 'in' },
        },
      ],
      outputs: [
        {
          name: 'tagged',
          from: { node: 'label', port: 'out' },
        },
      ],
    }, {
      sources: { source: original.id },
    })

    await expect(run.result('tagged')).resolves.toEqual({ label: 'mic', value: original })
    await expect(run.outcome).resolves.toEqual({ status: 'completed' })
  })

  it('does not allow a graph to name an output that it did not declare', async () => {
    const host = createMediaHost()
    const original = audioAsset(host)
    const run = host.startGraph({
      nodes: [
        {
          id: 'source',
          type: 'source.input',
          config: {
            accepts: {
              evidence: ['audio'],
              timing: 'recorded',
            },
          },
        },
      ],
      edges: [],
      outputs: [
        {
          name: 'audio',
          from: { node: 'source', port: 'out' },
        },
      ],
    }, {
      sources: { source: original.id },
    })
    expect(() => run.open('transcript')).toThrow(/Unknown graph output/)
    void run.stop()
    await run.outcome
  })
})
