/**
 * Speech frames: observation traffic for lip sync, never a cue.
 * Latest-wins, no ack, no retention; the Stage-Mate sidecar relay is the only main crossing.
 */
import type { SpeechAnalysisFrame } from '../contract/plugin-port'
import type { Unsubscribe } from '../contract/shared'

import { ContractFailureCode } from '../contract/shared'

/** The transport a frame takes between windows: a `BroadcastChannel` in an app, a loopback in a test. */
export interface SpeechFrameBroadcast {
  post: (frame: SpeechAnalysisFrame) => void
  onMessage: (handler: (frame: SpeechAnalysisFrame) => void) => Unsubscribe
}

/** What a producer may omit: the frame's clock is stamped here, once, so two windows cannot disagree about it. */
export type SpeechFrameInput = Omit<SpeechAnalysisFrame, 'at'> & { at?: number }

/** What one window's speech-frame bus is built from. */
export interface SpeechFrameBusOptions {
  /** Inter-window observation transport. Absent means this window both produces and consumes only locally. */
  broadcast?: SpeechFrameBroadcast
  /** The one main-crossing hop: the Stage-Mate sidecar relay. */
  sidecarRelay?: (frame: SpeechAnalysisFrame) => void
  /** Host clock, so a test can make frames deterministic. */
  now?: () => number
}

/** The frame stream one window publishes and observes. */
export interface SpeechFrameBus {
  /**
   * Publish one frame; latest-wins, so a slow subscriber simply misses it.
   */
  publish: (input: SpeechFrameInput) => SpeechAnalysisFrame
  /** Receive the frames this window produces *and* those another window broadcast. */
  subscribe: (handler: (frame: SpeechAnalysisFrame) => void) => Unsubscribe
  /** The last frame seen, for diagnostics only. Never replayed to a late subscriber. */
  latest: () => SpeechAnalysisFrame | undefined
  /** Frames handed to the sidecar relay since this bus was created. */
  relayedToSidecar: () => number
  dispose: () => void
}

/** Whether a value is a well-formed speech frame. */
export function isSpeechAnalysisFrame(value: unknown): value is SpeechAnalysisFrame {
  if (typeof value !== 'object' || value === null)
    return false
  const frame = value as Record<string, unknown>
  if (typeof frame.at !== 'number' || !Number.isFinite(frame.at))
    return false
  if (typeof frame.rms !== 'number' || !Number.isFinite(frame.rms))
    return false
  if (frame.mouthOpen !== undefined && (typeof frame.mouthOpen !== 'number' || !Number.isFinite(frame.mouthOpen)))
    return false
  if (frame.viseme !== undefined && typeof frame.viseme !== 'string')
    return false
  return true
}

/** Check a frame, returning an `INVALID_ENVELOPE` code rather than throwing. */
export function validateSpeechFrame(value: unknown): { ok: true, value: SpeechAnalysisFrame } | { ok: false, code: ContractFailureCode, message: string } {
  if (!isSpeechAnalysisFrame(value))
    return { ok: false, code: ContractFailureCode.INVALID_ENVELOPE, message: 'A speech frame needs a finite `at` and `rms`; `mouthOpen` and `viseme` are optional' }
  if (value.mouthOpen !== undefined && (value.mouthOpen < 0 || value.mouthOpen > 1))
    return { ok: false, code: ContractFailureCode.INVALID_ENVELOPE, message: '`mouthOpen` is 0..1; omit it when the analyzer has no mouth concept rather than sending a sentinel' }
  return { ok: true, value }
}

/** Builds this window's bus; without `broadcast`, frames stay local. */
export function createSpeechFrameBus(options: SpeechFrameBusOptions = {}): SpeechFrameBus {
  const { broadcast, sidecarRelay } = options
  const now = options.now ?? (() => Date.now())

  const handlers = new Set<(frame: SpeechAnalysisFrame) => void>()
  let latest: SpeechAnalysisFrame | undefined
  let relayed = 0

  const fanOut = (frame: SpeechAnalysisFrame) => {
    latest = frame
    for (const handler of [...handlers]) {
      try {
        handler(frame)
      }
      catch {
        // One subscriber must not stop the others or the producer.
      }
    }
  }

  const unsubscribeBroadcast = broadcast?.onMessage((frame) => {
    // Not re-broadcast: a loop would multiply frames by the window count.
    if (isSpeechAnalysisFrame(frame))
      fanOut(frame)
  })

  return {
    publish(input) {
      const frame: SpeechAnalysisFrame = { ...input, at: input.at ?? now() }
      const validated = validateSpeechFrame(frame)
      if (!validated.ok) {
        // Dropped, not fanned out.
        return frame
      }

      const value = validated.value
      fanOut(value)
      broadcast?.post(value)

      // The one hop that reaches main; a frame it misses is dropped, not retried.
      if (sidecarRelay) {
        try {
          sidecarRelay(value)
          relayed += 1
        }
        catch {
          // A missing sidecar must not silence this window's lip sync.
        }
      }

      return value
    },

    subscribe(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },

    latest: () => latest,
    relayedToSidecar: () => relayed,

    dispose() {
      handlers.clear()
      unsubscribeBroadcast?.()
    },
  }
}

/** Refuse a cue whose kind or payload claims to carry a speech frame. */
export function assertNotSpeechCue(payload: unknown): { ok: true } | { ok: false, code: ContractFailureCode, message: string } {
  if (typeof payload !== 'object' || payload === null)
    return { ok: true }

  const record = payload as Record<string, unknown>
  if (record.kind === 'speech-frame' || record.kind === 'speech') {
    return {
      ok: false,
      code: ContractFailureCode.INVALID_ENVELOPE,
      message: 'A speech frame is observation traffic, not a cue: subscribe to the frame bus instead',
    }
  }

  if (record.rms !== undefined || record.mouthOpen !== undefined) {
    return {
      ok: false,
      code: ContractFailureCode.INVALID_ENVELOPE,
      message: 'A cue payload carries no `rms`/`mouthOpen`: speech frames never travel as cues',
    }
  }

  return { ok: true }
}
