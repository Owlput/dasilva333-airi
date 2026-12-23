import { describe, expect, it } from 'vitest'

import {
  defineWorkerContract,
  isStreamOp,
  opEventId,
  opNames,
  PRIME_EVENT_ID,
  streamOp,
  unaryOp,
} from './contract'

const searchContract = defineWorkerContract({
  kind: 'search',
  ops: {
    index: unaryOp<{ documents: string[] }, number>(),
    query: unaryOp<{ text: string, limit: number }, string[]>(),
    watch: streamOp<void, string>(),
  },
})

describe('worker contract', () => {
  it('is the declaration it was given, not a copy', () => {
    const declared = {
      kind: 'search',
      ops: {
        ping: unaryOp<void, boolean>(),
      },
    }
    expect(defineWorkerContract(declared)).toBe(declared)
  })

  it('derives one event id per operation, prefixed by the kind', () => {
    const ids = opNames(searchContract).map(name => opEventId(searchContract.kind, name))

    expect(ids).toEqual(['search:index', 'search:query', 'search:watch'])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('keeps the prime handshake out of the contract namespace', () => {
    expect(PRIME_EVENT_ID).toBe('worker:prime')
    expect(opNames(searchContract).map(name => opEventId('search', name))).not.toContain(PRIME_EVENT_ID)
  })

  it('reports which operations stream', () => {
    expect(isStreamOp(searchContract.ops.index)).toBe(false)
    expect(isStreamOp(searchContract.ops.watch)).toBe(true)
  })

  it('sorts operation names, so the capability report is stable', () => {
    expect(opNames(searchContract)).toEqual(['index', 'query', 'watch'])
  })

  describe('validation', () => {
    it('rejects the kind the lifecycle protocol owns', () => {
      expect(() => defineWorkerContract({ kind: 'worker', ops: {} }))
        .toThrow(/reserved by the lifecycle protocol/)
    })

    it.each([
      ['search:', 'a colon would make event ids ambiguous'],
      ['', 'an empty kind prefixes nothing'],
      ['two words', 'whitespace in an event id is a bug waiting to happen'],
      ['-leading', 'the id must start alphanumeric'],
    ])('rejects kind %j (%s)', (kind) => {
      expect(() => defineWorkerContract({ kind, ops: {} })).toThrow(/must match/)
    })

    it.each(['has:colon', '', 'with space'])('rejects operation name %j', (name) => {
      expect(() => defineWorkerContract({
        kind: 'search',
        ops: {
          [name]: unaryOp(),
        },
      })).toThrow(/must match/)
    })

    it('rejects an operation that is not an op declaration', () => {
      expect(() => defineWorkerContract({
        kind: 'search',
        ops: { broken: null as never },
      }))
        .toThrow(/must be a unaryOp\(\) or streamOp\(\)/)
    })

    it('accepts a contract with no operations', () => {
      expect(() => defineWorkerContract({ kind: 'empty', ops: {} })).not.toThrow()
    })
  })
})
