/**
 * What the SDK needs from a model store (this module imports nothing):
 * - `owns(modelId)` — whether this store is responsible for the model.
 * - `measure()` — bytes held.
 * - `has(modelId)` / `clear(selector?)` — presence and eviction.
 * - `match` / `put` / `download` — optional; a read-only store omits them.
 *
 * A provider declares its store via `ProviderDefinition.cache`; register stores
 * with `./cache-registry`.
 */

/**
 * How far a store has got fetching one file of a model. Stores report per file;
 * `total` is the server's `content-length`, `0` when it was not sent.
 */
export interface ModelDownloadProgress {
  /** The file, named as the store names it. */
  file: string
  loaded: number
  total: number
  /** 0–100, or `0` while `total` is unknown. */
  percentage: number
}

export interface ModelDownloadOptions {
  onProgress?: (progress: ModelDownloadProgress) => void
}

/**
 * Which entries to drop. A string is a substring of the stored URL
 * (`Xenova/moondream2`); a predicate is a caller-owned policy.
 */
export type ModelSelector = string | ((url: string) => boolean)

/**
 * A store of model bytes. Every method may reject; the SDK treats a rejection as
 * "cannot answer", so one broken store does not blank out a settings page.
 */
export interface ModelStore {
  /** Stable identity, e.g. `transformers`, `laya`, `native`. Used by `getModelStore`. */
  readonly id: string
  /**
   * Whether `has` distinguishes one model from another. Defaults to `true`; `false`
   * marks a single-slot store where `has` answers for every id and `clear` empties it.
   */
  readonly perModel?: boolean
  /** Whether `modelId` is a model this store is responsible for. */
  owns: (modelId: string) => boolean
  /** Total bytes held, for the host's cache-size display. */
  measure: () => Promise<number>
  /** Whether the store currently holds `modelId`. */
  has: (modelId: string) => Promise<boolean>
  /**
   * Drop the entries `selector` names, or everything when omitted. Must be a no-op
   * for a model the store does not hold; the SDK calls it on every store claiming `owns`.
   */
  clear: (selector?: ModelSelector) => Promise<void>
  /** Answer a stored URL from storage, or `undefined` for a miss. */
  match?: (url: string) => Promise<Response | undefined>
  /** Keep the bytes of a response the caller fetched. */
  put?: (url: string, response: Response) => Promise<void>
  /**
   * Fetch and keep `modelId`'s bytes. A settings page offers a download button only
   * when this is present. Rejects on a failed fetch; the caller shows the message.
   */
  download?: (modelId: string, options?: ModelDownloadOptions) => Promise<void>
}
