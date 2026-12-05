/**
 * Stable cache keys for model artifacts.
 *
 * Pure hashing only — no storage, no browser APIs beyond WebCrypto — so both
 * the OPFS writer/reader (`the host's web-rwkv cache`) and the cache inspection
 * utilities (`./cache-utils`) derive the same key for the same model URL.
 */

/**
 * Derive a stable, filesystem-safe cache key from a model URL.
 *
 * Use when:
 * - Keying an OPFS cache entry for a model.
 *
 * Expects:
 * - The *stable* model URL (e.g. an HF `resolve/main` URL), not a signed CDN URL —
 *   signed URLs carry per-request query params and would never cache-hit.
 *
 * Returns:
 * - The lowercase hex SHA-256 of the URL.
 */
export async function cacheKeyForModel(modelUrl: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(modelUrl))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}
