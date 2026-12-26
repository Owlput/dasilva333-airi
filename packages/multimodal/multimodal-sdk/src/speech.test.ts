import type { SpeechFrameBroadcast } from './speech'

import { describe, expect, it } from 'vitest'

import { createSpeechFrameBus, isSpeechAnalysisFrame, validateSpeechFrame } from './speech'

describe('speech frames', () => {
  it('validates the vocabulary and rejects out-of-range mouth values', () => {
    expect(isSpeechAnalysisFrame({ at: 1, rms: 0.2, mouthOpen: 0.4 })).toBe(true)
    expect(isSpeechAnalysisFrame({ at: 1, rms: 0.2, viseme: 'A' })).toBe(true)
    expect(isSpeechAnalysisFrame({ at: 1, rms: Number.NaN })).toBe(false)
    expect(validateSpeechFrame({ at: 1, rms: 0.2, mouthOpen: 2 }).ok).toBe(false)
  })

  it('fans out locally latest-wins without queue or replay', () => {
    const bus = createSpeechFrameBus({ now: () => 5 })
    const received: number[] = []
    bus.subscribe(frame => received.push(frame.rms))

    expect(bus.publish({ rms: 0.4, mouthOpen: 0.6 }).at).toBe(5)
    bus.publish({ rms: 0.2, mouthOpen: 0.3 })

    expect(received).toEqual([0.4, 0.2])
    expect(bus.latest()?.mouthOpen).toBe(0.3)
    expect(bus.relayedToSidecar()).toBe(0)
  })

  it('drops a malformed frame instead of fanning it out', () => {
    const bus = createSpeechFrameBus()
    let observed = 0
    bus.subscribe(() => {
      observed += 1
    })

    bus.publish({ rms: Number.NaN })
    bus.publish({ rms: 0.5, mouthOpen: 2 })

    expect(observed).toBe(0)
    expect(bus.latest()).toBeUndefined()
  })

  it('reaches main only through the sidecar relay', () => {
    const relayed: number[] = []
    const bus = createSpeechFrameBus({
      now: () => 3,
      sidecarRelay: frame => relayed.push(frame.rms),
    })
    bus.publish({ rms: 0.7, mouthOpen: 0.8 })

    expect(relayed).toEqual([0.7])
    expect(bus.relayedToSidecar()).toBe(1)
    expect(bus.latest()?.rms).toBe(0.7)
  })

  it('keeps a malformed broadcast out of local subscribers', () => {
    let handler: Parameters<SpeechFrameBroadcast['onMessage']>[0] | undefined
    const bus = createSpeechFrameBus({
      broadcast: {
        post: () => {},
        onMessage: (next) => {
          handler = next
          return () => {}
        },
      },
    })
    let observed = 0
    bus.subscribe(() => {
      observed += 1
    })

    handler?.({ at: 1, rms: Number.NaN } as never)
    handler?.({ at: 1, rms: 0.3, mouthOpen: 0.4 })

    expect(observed).toBe(1)
  })
})
