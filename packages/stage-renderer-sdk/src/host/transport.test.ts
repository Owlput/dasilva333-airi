/**
 * Speech frames are observation traffic: they fan out locally, never become a cue, and reach main only via the sidecar relay.
 */
import type { SpeechAnalysisFrame, SpeechFrameBroadcast } from '@proj-airi/multimodal-sdk'

import { createSpeechFrameBus } from '@proj-airi/multimodal-sdk'
import { describe, expect, it } from 'vitest'

import { ContractFailureCode, CueKind, CueSource, RendererMountPurpose } from '../contract'
import { validateCueEnvelope } from '../validate'
import { assertNotSpeechCue } from './speech'
import { createTestHost, envelope } from './testing/harness'
import { STUB_DRIVER_ID } from './testing/stub-driver'

/** An in-memory observation channel: what a `BroadcastChannel` is to the app, with no process boundary. */
function createLoopbackBroadcast(): SpeechFrameBroadcast & { subscribers: number } {
  const handlers = new Set<(frame: SpeechAnalysisFrame) => void>()
  return {
    get subscribers() {
      return handlers.size
    },
    post(frame) {
      for (const handler of [...handlers])
        handler(frame)
    },
    onMessage(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
  }
}

describe('speech frames', () => {
  it('fan out locally and across the observation transport, latest-wins', () => {
    const transport = createLoopbackBroadcast()
    const analyzerWindow = createSpeechFrameBus({
      broadcast: transport,
      now: () => 5,
    })
    const actorWindow = createSpeechFrameBus({ broadcast: transport })

    const received: SpeechAnalysisFrame[] = []
    actorWindow.subscribe(frame => received.push(frame))

    analyzerWindow.publish({ rms: 0.4, mouthOpen: 0.6 })
    analyzerWindow.publish({ rms: 0.2, mouthOpen: 0.3 })

    // Two frames, no queue, no replay.
    expect(received).toHaveLength(2)
    expect(received[1]?.mouthOpen).toBe(0.3)
    expect(received[0]?.at).toBe(5)
    expect(actorWindow.latest()?.rms).toBe(0.2)
  })

  it('drops a malformed frame instead of fanning it out', () => {
    const bus = createSpeechFrameBus({
      now: () => 1,
    })
    const received: SpeechAnalysisFrame[] = []
    bus.subscribe(frame => received.push(frame))

    bus.publish({ rms: Number.NaN })
    bus.publish({ rms: 0.5, mouthOpen: 2 })

    expect(received).toHaveLength(0)
    expect(bus.latest()).toBeUndefined()
  })

  it('never creates a broker transaction and never delivers a cue', async () => {
    const host = await createTestHost()
    const window = host.openWindow('control-strip')
    await window.mount({ surface: 'acting', purpose: 'acting' })

    const bus = createSpeechFrameBus()
    let observed = 0
    bus.subscribe(() => {
      observed += 1
    })

    for (let index = 0; index < 30; index++)
      bus.publish({ rms: index / 30, mouthOpen: index / 30 })

    expect(observed).toBe(30)
    expect(host.core.broker.pendingCount()).toBe(0)
    expect(host.driver.delivered).toHaveLength(0)
    await host.close()
  })

  it('refuses a cue that claims to carry a speech frame', async () => {
    const host = await createTestHost()
    const window = host.openWindow('control-strip')
    await window.mount({ surface: 'acting', purpose: 'acting' })

    // Beyond the type system: this is the shape a buggy producer would send.
    const attempted = await window.cueChannel.send({
      source: CueSource.HOST,
      override: false,
      cues: [
        { kind: 'speech-frame', rms: 0.5, mouthOpen: 0.5 },
      ],
      target: { modelDriverId: STUB_DRIVER_ID, purpose: RendererMountPurpose.ACTING },
    } as never)

    expect(attempted.ok).toBe(false)
    if (!attempted.ok)
      expect(attempted.error.code).toBe(ContractFailureCode.INVALID_ENVELOPE)
    expect(host.driver.delivered).toHaveLength(0)

    // The validator enforces the same rule for any sender.
    const direct = validateCueEnvelope({
      cues: [
        { kind: 'speech-frame' },
      ],
      source: CueSource.HOST,
      override: false,
      target: { modelDriverId: STUB_DRIVER_ID },
    })
    expect(direct.ok).toBe(false)

    expect(assertNotSpeechCue({ kind: 'speech-frame' }).ok).toBe(false)
    expect(assertNotSpeechCue({ kind: CueKind.ACT, rms: 0.2 }).ok).toBe(false)
    expect(assertNotSpeechCue({ kind: CueKind.ACT, actToken: 'happy' }).ok).toBe(true)

    await host.close()
  })

  it('reaches main only through the sidecar relay', () => {
    const transported: SpeechAnalysisFrame[] = []
    const plain = createSpeechFrameBus({
      now: () => 2,
    })
    plain.publish({ rms: 0.5 })

    const relayed: SpeechAnalysisFrame[] = []
    const withSidecar = createSpeechFrameBus({
      now: () => 3,
      sidecarRelay: (frame) => {
        relayed.push(frame)
      },
    })

    withSidecar.subscribe(frame => transported.push(frame))
    withSidecar.publish({ rms: 0.7, mouthOpen: 0.8 })

    // A bus with no sidecar relay has nowhere to cross main, and says so.
    expect(plain.relayedToSidecar()).toBe(0)
    // The sidecar relay receives the frame once, with no ack or settlement.
    expect(relayed).toHaveLength(1)
    expect(withSidecar.relayedToSidecar()).toBe(1)
    expect(transported).toHaveLength(1)
  })

  it('keeps a cue that addresses the stub mount working while frames flow', async () => {
    const host = await createTestHost()
    const window = host.openWindow('control-strip')
    await window.mount({ surface: 'acting', purpose: 'acting' })

    const bus = createSpeechFrameBus()
    bus.publish({ rms: 0.1, mouthOpen: 0.1 })

    const receipt = await window.cueChannel.send(envelope('acting'))
    expect(receipt.ok).toBe(true)
    if (receipt.ok)
      await receipt.value.settled
    // A cue still works while frames flow.
    expect(host.driver.delivered).toHaveLength(1)

    await host.close()
  })
})
