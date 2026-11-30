/**
 * The identities that address a model, its profile, and the character that points at them.
 *
 * Owner: AIRI. A driver receives `modelId` and `profileId` and treats both as opaque keys.
 */

/**
 * Identity of a model, minted by AIRI's Adapter; a driver must persist it unchanged and never invent one.
 */
export type ModelId = string

/** Identity of a model profile, minted by AIRI's Adapter under the same rule as `ModelId`. */
export type ModelProfileId = string

/** Identity of a character; the only one of the three a driver never receives as a key. */
export type CharacterId = string

/**
 * Which state a model is in on both sides of the boundary; all three persist.
 */
export type ModelState
  = /** Neither side can reach or reference it. */
    | 'unimported'
  /** The driver ships, enumerates and references it; AIRI cannot, so it must be imported before a card names it. */
    | 'builtin'
  /** Imported: both sides enumerate and reference it under the Adapter-minted ids. */
    | 'imported'
