/**
 * What each modality's result *is*.
 *
 * `./taxonomy` names the representations; this file says what value crosses the
 * seam for each of them, so a result's type follows from the modality that
 * produced it rather than from the provider that produced it.
 *
 * Four are structural and live here — audio samples, a motion clip, a normalized
 * signal sample and a pose frame. The rest are native (`string`, `ImageData`,
 * `Float32Array`), `label` is the canonical floor a decider refines, and `video`
 * is uninhabited because no provider writes it yet.
 */

import type { Modality } from './taxonomy'

/** A number in [0, 1], inclusive both ends. */
export type UnitInterval = number

/**
 * Position in a normalized stream: [0, 1], or -1 when the length is unknown.
 *
 * The same convention as `ProgressPayload.percent` in `../protocol`: one spelling
 * for "indeterminate", not two. A continuous stream sets it on every item,
 * because it never has an end to normalize against.
 */
export type Position = UnitInterval | -1

/**
 * Decoded audio.
 *
 * This is already the wire shape of every audio provider — kokoro, moss and
 * pocket-tts each stream `Float32Array` samples with a rate, and the WAV a caller
 * sees today is encoded by the client afterwards.
 */
export interface AudioClip {
  /** Interleaved samples in [-1, 1]. */
  samples: Float32Array
  sampleRate: number
  channels: number
}

/** A generated motion clip, in FlowMDM's feature layout. */
export interface MotionClip {
  features: Float32Array
  seqLen: number
}

/** One normalized reading of a measured signal. */
export interface SignalSample {
  /** [0, 1] across a stream with a known end; -1 when it has none. */
  at: Position
  /** The measurement, always [0, 1]. Never a sentinel. */
  value: UnitInterval
}

/** One landmark produced by a pose, hand or face tracker. */
export interface PoseLandmark {
  /** Normalized image-space position for `landmarks2d`, metric position for `worldLandmarks`. */
  x: number
  y: number
  z: number
  visibility?: number
  presence?: number
}

/** One tracked body skeleton in a single frame. */
export interface PoseObservation {
  landmarks2d?: PoseLandmark[]
  worldLandmarks?: PoseLandmark[]
}

/** One tracked hand in a single frame. */
export interface PoseHandObservation {
  handedness: 'Left' | 'Right'
  landmarks2d: PoseLandmark[]
  score?: number
}

/** One tracked face in a single frame. */
export interface PoseFaceObservation {
  hasFace?: boolean
  landmarks2d?: PoseLandmark[]
}

/**
 * One sampled frame's landmarks.
 *
 * `t` is the source-frame timestamp in milliseconds, not the time inference
 * finished. A missing part means that part was not requested or was not
 * detected; a tracker never substitutes an empty zeroed skeleton.
 */
export interface PoseFrame {
  t: number
  width: number
  height: number
  pose?: PoseObservation
  hands?: PoseHandObservation[]
  face?: PoseFaceObservation
}

/** The value each modality produces. */
export interface ModalityValue {
  text: string
  audio: AudioClip
  image: ImageData
  /** No provider writes video: uninhabited, so the map stays total. */
  video: never
  pose: PoseFrame
  vector: Float32Array
  motion: MotionClip
  /**
   * A bounded outcome. What one *is* belongs to the decider — a laya choice, a
   * guard outcome with its evidence — so the erased floor is `unknown` and an
   * provider narrows it through its own stream parameter.
   */
  label: unknown
  /**
   * A chat turn. The concrete shape is `ChatOutput` in `../chat`; the erased
   * floor is `unknown` for the same reason `label` is — the provider names its own
   * value, and the directory never reads one.
   */
  chat: unknown
  signal: SignalSample
}

/** One modality's result type. */
export type Artifact<M extends Modality> = ModalityValue[M]
