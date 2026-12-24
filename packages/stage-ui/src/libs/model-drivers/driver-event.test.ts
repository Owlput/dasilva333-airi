import { describe, expect, it } from 'vitest'

import { driverEventPayload } from './driver-event'

describe('driverEventPayload', () => {
  it('leaves a Vue component emit payload unchanged', () => {
    const selection = { modelId: 'model-1', profileId: 'profile-1' }
    expect(driverEventPayload(selection)).toBe(selection)
  })

  it('unwraps the single argument a Vue custom element puts in detail', () => {
    const selection = { modelId: 'model-1', profileId: 'profile-1' }
    const event = new CustomEvent('select', { detail: [selection] })
    expect(driverEventPayload(event)).toBe(selection)
  })

  it('keeps a direct custom element detail payload', () => {
    const state = { ok: true }
    expect(driverEventPayload(new CustomEvent('state-change', { detail: state }))).toBe(state)
  })
})
