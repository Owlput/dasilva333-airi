import type { GraphNodeDefinition } from './types'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { registerMultimodalGraphNodes } from './graph-nodes'
import { MediaHost } from './host'

const withdrawals: Array<() => void> = []

function node(type: string): GraphNodeDefinition {
  return {
    type,
    version: 1,
    ports: () => ({ inputs: [], outputs: [{ name: 'out', kind: 'test', delivery: 'stream' }] }),
    create: () => ({
      run: async () => {},
    }),
  }
}

afterEach(() => {
  for (const withdraw of withdrawals.splice(0))
    withdraw()
})

describe('runtime graph-node contributions', () => {
  it('mounts a registered node in new hosts and withdraws it from later hosts', () => {
    const definition = node('test.sink')
    const withdraw = registerMultimodalGraphNodes([definition])
    withdrawals.push(withdraw)

    const before = new MediaHost({ id: 'before' })
    expect(before.nodes.get('test.sink', 1)).toMatchObject({ type: 'test.sink', version: 1 })

    withdraw()
    withdrawals.length = 0

    expect(() => before.nodes.get('test.sink', 1)).not.toThrow()
    const after = new MediaHost({ id: 'after' })
    expect(() => after.nodes.get('test.sink', 1)).toThrow('Unknown node type')
  })

  it('refuses a second definition for the same type and version', () => {
    const withdraw = registerMultimodalGraphNodes([node('test.duplicate')])
    withdrawals.push(withdraw)

    expect(() => registerMultimodalGraphNodes([node('test.duplicate')]))
      .toThrow('Graph node test.duplicate@1 is already registered')
  })

  it('does not call a withdrawn node from a new run', async () => {
    const definition = node('test.withdrawn')
    const create = vi.spyOn(definition, 'create')
    const withdraw = registerMultimodalGraphNodes([definition])
    withdrawals.push(withdraw)
    const host = new MediaHost({ id: 'snapshot' })
    withdraw()
    withdrawals.length = 0

    const run = host.startGraph({
      nodes: [{ id: 'sink', type: 'test.withdrawn', version: 1 }],
      edges: [],
      outputs: [{ name: 'out', from: { node: 'sink', port: 'out' } }],
    })
    const outcome = await run.outcome

    expect(outcome.status).toBe('completed')
    expect(create).toHaveBeenCalledOnce()
  })
})
