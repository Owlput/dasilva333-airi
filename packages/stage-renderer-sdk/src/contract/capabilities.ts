/**
 * Capability discovery, addressing and mapping; the renderer owns the record and AIRI keeps no copy.
 */

/** The kind of thing a capability descriptor names. */
export enum ModelCapabilityKind {
  /** One expression unit, in the format's own vocabulary. */
  EXPRESSION = 'expression',
  /** Playable motion/animation. */
  MOTION = 'motion',
  /** A defined set of parameters and settings of a model, including outfit and raw parameters. */
  PROFILE = 'profile',
  /** Raw numeric parameter a renderer can drive. */
  PARAMETER = 'parameter',
  /** One visual effect family, addressed by `EffectCue.effect`. */
  EFFECT = 'effect',
  /** A place the renderer can put its camera on; also the target of a gaze by point of interest. */
  POINT_OF_INTEREST = 'pointOfInterest',
}

/** One renderer-native addressable thing; `key` is opaque to AIRI but must stay stable across sessions. */
export interface ModelCapabilityDescriptor {
  key: string
  kind: ModelCapabilityKind
  /** Suggested human label; the renderer's own UI owns the stored value. */
  label?: string
  /** Optional grouping (motion group, outfit family, parameter set). */
  group?: string[]
  /** Optional extra facts (duration, loopable, requires setup). Opaque to AIRI. */
  meta?: Record<string, unknown>
}

/** The ACT token families AIRI's marker parser resolves. */
export enum ActTokenKind {
  EMOTION = 'emotion',
  MOTION = 'motion',
  VFX = 'vfx',
}

/** One token a driver accepts, with the ACT family that may carry it. */
export interface CapabilityVocabularyItem {
  /** Renderer-native key, exactly as it must appear inside the token. */
  key: string
  /** Which ACT token family may carry this key. */
  tokenKind: ActTokenKind
  /** Human-facing name; the renderer's own UI owns it. */
  label: string
}

/**
 * The token list a driver accepts right now; it must stay stable for a given model and selection.
 */
export interface CapabilityVocabulary {
  items: CapabilityVocabularyItem[]
  /** Renderer-authored usage notes to carry alongside the list. */
  instructions?: string
}
