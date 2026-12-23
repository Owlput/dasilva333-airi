import { describe, expect, it } from 'vitest'

import { describeExecutionProviders, resolveExecutionProviders } from './node-device'

describe('resolveExecutionProviders', () => {
  it('stays on the CPU provider unless a GPU is asked for', () => {
    expect(resolveExecutionProviders()).toEqual({ device: 'cpu', gpuUnavailable: false })
    // Windows alone is not a reason to pick a provider.
    expect(resolveExecutionProviders({ windows: true })).toEqual({ device: 'cpu', gpuUnavailable: false })
  })

  it('names the discrete adapter on Windows', () => {
    expect(resolveExecutionProviders({ gpu: true, windows: true })).toEqual({
      device: 'dml',
      sessionOptions: {
        executionProviders: [
          { name: 'dml', deviceId: 1 },
        ],
      },
      gpuUnavailable: false,
    })
  })

  it('honours an explicit adapter index', () => {
    const config = resolveExecutionProviders({ gpu: true, windows: true, adapterIndex: 2 })
    expect(config.sessionOptions?.executionProviders).toEqual([
      { name: 'dml', deviceId: 2 },
    ])
  })

  it('reports a GPU request than cannot be served instead of silently using the CPU', () => {
    expect(resolveExecutionProviders({ gpu: true, windows: false })).toEqual({
      device: 'cpu',
      gpuUnavailable: true,
    })
  })
})

describe('describeExecutionProviders', () => {
  it('says which provider and adapter a run is measuring', () => {
    expect(describeExecutionProviders(resolveExecutionProviders())).toBe('cpu')
    expect(describeExecutionProviders(resolveExecutionProviders({ gpu: true, windows: true }))).toBe('dml (DirectML adapter 1)')
    expect(describeExecutionProviders(resolveExecutionProviders({ gpu: true, windows: true, adapterIndex: 0 }))).toBe('dml (DirectML adapter 0)')
    expect(describeExecutionProviders(resolveExecutionProviders({ gpu: true }))).toBe('cpu (no DirectML outside Windows)')
  })
})
