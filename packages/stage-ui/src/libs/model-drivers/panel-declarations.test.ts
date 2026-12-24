import type { ModelDriverPanelDeclaration } from '@proj-airi/stage-renderer-sdk'

import { ContractFailureCode, ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { loadPanelDeclarations } from './panel-declarations'

describe('loadPanelDeclarations', () => {
  it('queries the manager through the generic entry loader', async () => {
    const declarations: ModelDriverPanelDeclaration[] = [{
      id: 'one',
      label: 'One',
      component: async () => ({ default: {} as never }),
    }]
    let request: unknown
    const result = await loadPanelDeclarations(async (input) => {
      request = input
      return { ok: true, value: { declarations: async () => declarations } }
    }, 'test.driver')

    expect(request).toEqual({ driverId: 'test.driver', kind: ModelDriverEntryKind.PANELS })
    expect(result).toEqual({ ok: true, value: declarations })
  })

  it('treats a driver with no panels entry as an empty list', async () => {
    const result = await loadPanelDeclarations(async () => ({ ok: true, value: null }), 'test.driver')
    expect(result).toEqual({ ok: true, value: [] })
  })

  it('accepts a constant default declaration list', async () => {
    const declarations: ModelDriverPanelDeclaration[] = []
    const result = await loadPanelDeclarations(async () => ({ ok: true, value: { default: declarations } }), 'test.driver')
    expect(result).toEqual({ ok: true, value: declarations })
  })

  it('reports a module that resolves no declaration list', async () => {
    const result = await loadPanelDeclarations(async () => ({ ok: true, value: {} }), 'test.driver')
    expect(result).toMatchObject({ ok: false, error: { code: ContractFailureCode.INVALID_ENTRYPOINT } })
  })

  it('reports a declaration function that throws', async () => {
    const result = await loadPanelDeclarations(async () => ({
      ok: true,
      value: { declarations: async () => { throw new Error('broken declarations') } },
    }), 'test.driver')
    expect(result).toMatchObject({
      ok: false,
      error: { code: ContractFailureCode.INVALID_ENTRYPOINT, message: expect.stringContaining('broken declarations') },
    })
  })
})
