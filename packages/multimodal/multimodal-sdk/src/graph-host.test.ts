import type { SourceConnection } from './source'

import { describe, expect, it, vi } from 'vitest'

import { defineNode } from './graph'
import {
  createMultimodalGraphClient,
  createMultimodalGraphService,
  createMultimodalSdkDefinition,
  MultimodalGraphHost,
  VIRTUAL_VIDEO_SINK_ID,
} from './graph-host'
import { createMediaHost } from './host'
import { VIDEO_SAMPLER_NODE_TYPE } from './video-sampler'

function liveValueSource(open: () => void): SourceConnection {
  return {
    id: 'test-video',
    label: 'Test video',
    kind: 'media-stream',
    declaration: {
      mediaKinds: ['video'],
      evidence: ['picture'],
      timing: 'live',
    },
    async open({ signal }) {
      open()
      return {
        values: (async function* () {
          for (let value = 1; value <= 3; value++) {
            if (signal.aborted)
              return
            yield value
          }
        })(),
        close: () => {},
      }
    },
  }
}

function nodePorts() {
  return {
    inputs: [{ name: 'in', kind: 'media-stream', mode: 'live' as const, delivery: 'stream' as const }],
    outputs: [{ name: 'out', kind: 'media-stream', mode: 'live' as const, delivery: 'stream' as const }],
  }
}

function testConfig() {
  return {
    graph: {
      nodes: [
        {
          id: 'input',
          type: 'source.input',
          version: 1,
          config: {
            accepts: {
              mediaKinds: ['video'],
              evidence: ['picture'],
              timing: 'live',
            },
          },
        },
        {
          id: 'pass',
          type: 'test.pass',
          version: 1,
        },
      ],
      edges: [{
        from: { node: 'input', port: 'out' },
        to: { node: 'pass', port: 'in' },
      }],
      outputs: [{
        name: 'out',
        from: { node: 'pass', port: 'out' },
        overflow: 'drop-oldest' as const,
      }],
    },
    sources: { input: 'test-video' },
    sink: {
      id: VIRTUAL_VIDEO_SINK_ID,
      output: 'out',
    },
  }
}

describe('multimodal graph host', () => {
  it('enumerates serializable nodes, sources and sinks', () => {
    const graphHost = new MultimodalGraphHost({ id: 'catalog-host' })
    const catalog = graphHost.catalog()

    expect(catalog.nodes.map(node => node.type)).toEqual(expect.arrayContaining(['source.input', VIDEO_SAMPLER_NODE_TYPE]))
    expect(catalog.sources.some(source => source.id === 'test-video')).toBe(false)
    expect(catalog.sinks).toContainEqual(expect.objectContaining({ id: VIRTUAL_VIDEO_SINK_ID }))
    for (const node of catalog.nodes) {
      expect(node).not.toHaveProperty('create')
      expect(node).not.toHaveProperty('ports')
      expect(JSON.parse(JSON.stringify(node))).toEqual(node)
    }
  })

  it('opens the virtual source only when consumed, then unregisters it', async () => {
    const host = createMediaHost({ id: 'graph-test' })
    const graphHost = new MultimodalGraphHost({ host })
    host.registerNode(defineNode({
      type: 'test.pass',
      version: 1,
      ports: nodePorts,
      describe: nodePorts,
      create() {
        return {
          async run(context, inputs) {
            for await (const value of inputs.in)
              await context.emit('out', value)
          },
        }
      },
    }))
    const opened = vi.fn()
    host.registerSource(liveValueSource(opened))

    const configured = graphHost.configure(testConfig())
    expect(opened).not.toHaveBeenCalled()
    expect(host.getSource(configured.sourceId)).toBeDefined()

    const source = host.getSource(configured.sourceId)!
    const session = await source.open({ signal: new AbortController().signal })
    const values: unknown[] = []
    for await (const value of session.values)
      values.push(value)
    await session.close()

    expect(opened).toHaveBeenCalledTimes(1)
    expect(values).toEqual([1, 2, 3])
    await vi.waitFor(() => {
      expect(host.getSource(configured.sourceId)).toBeUndefined()
    })
  })

  it('serves the catalog and configuration through the multimodal SDK entry', async () => {
    const graphHost = new MultimodalGraphHost({ id: 'protocol-host' })
    graphHost.host.registerSource(liveValueSource(() => {}))
    const service = createMultimodalGraphService(graphHost)
    const client = createMultimodalGraphClient(message => service.receive(message))

    const catalog = await client.catalog()
    expect(catalog.nodes.some(node => node.type === VIDEO_SAMPLER_NODE_TYPE)).toBe(true)
    expect(catalog.sources.map(source => source.id)).toContain('test-video')

    const definition = createMultimodalSdkDefinition(graphHost)
    expect(definition.identity).toBe('multimodal')
    const runtime = definition.start()
    expect(runtime.api.catalog().sinks.map(sink => sink.id)).toContain(VIRTUAL_VIDEO_SINK_ID)

    await expect(client.configure({
      ...testConfig(),
      sink: { id: 'missing-sink', output: 'out' },
    })).rejects.toThrow(/Unknown sink/)
    await expect(client.configure({
      ...testConfig(),
      graph: {
        ...testConfig().graph,
        nodes: [{ id: 'bad', type: 'test.unknown', version: 1 }],
        edges: [],
        outputs: [],
      },
    })).rejects.toThrow()

    await service.dispose()
  })
})
