import type { MocapConfig } from './types'

import { describe, expect, it } from 'vitest'

import { createScheduler } from './scheduler'

function config(overrides: Partial<MocapConfig> = {}): MocapConfig {
  return {
    enabled: { pose: true, hands: true, face: true },
    hz: { pose: 10, hands: 20, face: 30 },
    maxPeople: 1,
    ...overrides,
  }
}

describe('mediaPipe task scheduler', () => {
  it('plans disabled and zero-rate trackers out', () => {
    const scheduler = createScheduler(config({
      enabled: { pose: true, hands: false, face: true },
      hz: { pose: 10, hands: 20, face: 0 },
    }))

    expect(scheduler.plan(1000)).toEqual(['pose'])
  })

  it('tracks due times independently per tracker', () => {
    const scheduler = createScheduler(config())

    expect(scheduler.plan(1000)).toEqual(['pose', 'hands', 'face'])
    expect(scheduler.plan(1025)).toEqual([])
    expect(scheduler.plan(1040)).toEqual(['face'])
    expect(scheduler.plan(1050)).toEqual(['hands'])
    expect(scheduler.plan(1075)).toEqual(['face'])
    expect(scheduler.plan(1100)).toEqual(['pose', 'hands'])
  })
})
