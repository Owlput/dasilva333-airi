/**
 * URL helpers for the legacy `chatterbox` alias of the local AIRI Audio Server.
 *
 * The app-shaped metadata reached for `stores/providers/helpers.ts`; a provider
 * definition owns its endpoint shapes now, so the three functions live beside the
 * vendor that needs them and keep their original behaviour.
 */

/** Trim a base URL and guarantee a single trailing slash. */
export function normalizeProviderBaseUrl(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed)
    return ''

  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`
}

/** The `/v1/` root that answers `/voices`, `/models` and `/capabilities`. */
export function toV1SpeechBaseUrl(value: unknown): string {
  const normalized = normalizeProviderBaseUrl(value)
  if (!normalized)
    return ''

  return normalized.endsWith('/v1/') ? normalized : `${normalized}v1/`
}

/** The server root that still answers `/health` and `/chatterbox/capabilities`. */
export function toProviderRootBaseUrl(value: unknown): string {
  return toV1SpeechBaseUrl(value).replace(/\/v1\/$/, '/')
}

export function isUrl(url: string): boolean {
  try {
    // eslint-disable-next-line no-new
    new URL(url)
    return true
  }
  catch {
    return false
  }
}
