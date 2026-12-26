/**
 * Speech frames: observation traffic for lip sync, never a cue.
 * Latest-wins, no ack, no retention; the Stage-Mate sidecar relay is the only main crossing.
 */

/** One low-rate speech analysis sample. */
export interface SpeechAnalysisFrame {
  /** Host clock, milliseconds. */
  at: number
  /** Root-mean-square amplitude of the analysed window, 0..1. */
  rms: number
  /** Mouth openness, 0..1; absent means no mouth concept, which a renderer MUST distinguish from `0`. */
  mouthOpen?: number
  /** Optional viseme id from the analyzer's own vocabulary. */
  viseme?: string
}

/** The transport a frame takes between windows: a `BroadcastChannel` in an app, a loopback in a test. */
export interface SpeechFrameBroadcast {
  post: (frame: SpeechAnalysisFrame) => void
  onMessage: (handler: (frame: SpeechAnalysisFrame) => void) => () => void
  close?: () => void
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
  subscribe: (handler: (frame: SpeechAnalysisFrame) => void) => () => void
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

/** Check a frame without throwing. */
export function validateSpeechFrame(value: unknown): { ok: true, value: SpeechAnalysisFrame } | { ok: false, code: 'INVALID_ENVELOPE', message: string } {
  if (!isSpeechAnalysisFrame(value))
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'A speech frame needs a finite `at` and `rms`; `mouthOpen` and `viseme` are optional' }
  if (value.mouthOpen !== undefined && (value.mouthOpen < 0 || value.mouthOpen > 1))
    return { ok: false, code: 'INVALID_ENVELOPE', message: '`mouthOpen` is 0..1; omit it when the analyzer has no mouth concept rather than sending a sentinel' }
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
      broadcast?.close?.()
    },
  }
}

function browserSpeechFrameBroadcast(): SpeechFrameBroadcast | undefined {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined')
    return undefined

  const channel = new BroadcastChannel('airi-speech-frames')
  const handlers = new Set<(frame: SpeechAnalysisFrame) => void>()
  const listener = (event: MessageEvent) => {
    if (!isSpeechAnalysisFrame(event.data))
      return
    for (const handler of [...handlers]) {
      try {
        handler(event.data)
      }
      catch {
        // Keep the observation bus alive for the other subscribers.
      }
    }
  }
  channel.addEventListener('message', listener)

  return {
    post: frame => channel.postMessage(frame),
    onMessage(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    close() {
      channel.removeEventListener('message', listener)
      handlers.clear()
      channel.close()
    },
  }
}

let windowSpeechFrameBus: SpeechFrameBus | undefined

/** The one speech-frame bus for this renderer window. */
export function getSpeechFrameBus(): SpeechFrameBus {
  windowSpeechFrameBus ??= createSpeechFrameBus({ broadcast: browserSpeechFrameBroadcast() })
  return windowSpeechFrameBus
}
