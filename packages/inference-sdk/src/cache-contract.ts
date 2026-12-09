/**
 * What the SDK needs from a model store, and nothing about how one is built.
 *
 * This module imports nothing on purpose. A store is the *only* thing that knows
 * a platform's storage — Cache Storage, OPFS, a directory, a native plugin — and
 * the only thing that knows which provider's models it holds. The SDK asks three
 * questions and never learns the answer's shape:
 *
 * - `owns(modelId)` — is this model yours? This is the generic replacement for
 *   the substring dispatch that used to live here: a store that holds one
 *   anonymous slot answers for exactly one model id, a shared cache answers for
 *   every model it has seen, a native bridge answers for what the plugin lists.
 * - `measure()` — how many bytes are you holding?
 * - `has(modelId)` / `clear(selector?)` — is it present, and drop it.
 *
 * `match` and `put` are the byte-level pair, optional because a read-only or
 * single-slot store does not need them. They are deliberately Web-Cache shaped:
 * both a browser `Cache` and a directory of files can answer them, which is what
 * lets a provider download through its store without learning where the store is.
 *
 * Registrations come from downstream — a host application, a provider, a test
 * lane — through `./cache-registry`. The SDK holds neither a name nor a layout.
 */

/**
 * Which entries to drop.
 *
 * A string is a substring of the stored URL (`Xenova/moondream2`), which is how
 * a settings row names a model. A predicate is for a policy the caller owns and
 * the store cannot know — "every whisper shard except this one".
 */
export type ModelSelector = string | ((url: string) => boolean)

/**
 * A store of model bytes, registered by whoever owns the storage.
 *
 * Every method may reject; the SDK treats a rejection as "this store cannot
 * answer" rather than as a failure, because a cache is reporting, not control
 * flow, and one broken store must not blank out a settings page.
 */
export interface ModelStore {
  /** Stable identity, e.g. `transformers`, `laya`, `native`. Used by `getModelStore`. */
  readonly id: string
  /** Whether `modelId` is a model this store is responsible for. */
  owns: (modelId: string) => boolean
  /** Total bytes held, for the host's cache-size display. */
  measure: () => Promise<number>
  /** Whether the store currently holds `modelId`. */
  has: (modelId: string) => Promise<boolean>
  /**
   * Drop the entries `selector` names, or everything when omitted.
   *
   * A store must be a no-op for a model it does not hold: the SDK calls `clear`
   * on every store that claimed `owns(modelId)`.
   */
  clear: (selector?: ModelSelector) => Promise<void>
  /** Answer a stored URL from storage, or `undefined` for a miss. */
  match?: (url: string) => Promise<Response | undefined>
  /** Keep the bytes of a response the caller fetched. */
  put?: (url: string, response: Response) => Promise<void>
}
