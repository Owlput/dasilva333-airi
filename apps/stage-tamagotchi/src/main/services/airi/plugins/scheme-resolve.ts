import process from 'node:process'
/**
 * The `airi-plugin://` allowlist (§5.5), kept free of Electron so the security rules
 * are testable in Node: the scheme adds only the transport around this function.
 *
 * URL shape: `airi-plugin://local/<serveToken>/<relpath>` — the token (base64url of
 * the canonical recordKey) selects a DISCOVERED plugin root; nothing else is ever
 * readable. The handler is an allowlist, not a file server: unknown tokens, escaped
 * paths, and non-module bytes all answer as 404, never as a guess (§5.5 rule 2/3).
 */

import { realpath, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

export const PLUGIN_SCHEME = 'airi-plugin'
export const PLUGIN_SCHEME_HOST = 'local'

const MODULE_MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
}

export type SchemeResolution
  = | { ok: true, filePath: string, mime: string }
    | { ok: false, status: number, reason: string }

const notFound = (reason: string): SchemeResolution => ({ ok: false, status: 404, reason })

export async function resolvePluginRequest(
  rawUrl: string | URL,
  roots: () => Map<string, string>,
): Promise<SchemeResolution> {
  let url: URL
  try {
    url = typeof rawUrl === 'string'
      ? new URL(rawUrl)
      : rawUrl
  }
  catch {
    return notFound('unparseable url')
  }
  if (url.protocol !== `${PLUGIN_SCHEME}:` || url.host !== PLUGIN_SCHEME_HOST) {
    return notFound(`not a ${PLUGIN_SCHEME}://${PLUGIN_SCHEME_HOST} address`)
  }

  // Empty segments are dropped first: `/..%2f`-style shapes and any attempt to forge
  // an absolute path (`//etc/passwd`) collapse into plain relative segments here —
  // there is no representation left for "absolute" past this line.
  const segments = url.pathname.split('/').filter(segment => segment.length > 0)
  if (segments.length < 2) {
    return notFound('expected /<token>/<path>')
  }
  const [tokenSegment, ...relSegments] = segments

  let relPath: string
  try {
    // Decoding happens BEFORE any traversal reasoning: `%2e%2e%2f` IS `../` and must
    // be judged as such, not smuggled through a pre-decode string check.
    relPath = relSegments.map(segment => decodeURIComponent(segment)).join('/')
  }
  catch {
    return notFound('malformed percent-encoding')
  }
  // `..`/`.` segments are refused outright, and so is any backslash: on win32 a
  // decoded `%5c` is a path separator, and a legitimate module specifier never needs
  // one inside a segment.
  if (relPath.split('/').some(segment => segment === '..' || segment === '.' || segment.includes('\\'))) {
    return notFound('traversal segments are refused outright')
  }

  // The token is the base64url of the canonical recordKey (§5.5 rule 2: only roots
  // registered by the last scan answer at all).
  const recordRoot = roots().get(tokenSegment)
  if (!recordRoot) {
    return notFound('no such record token')
  }

  const ext = relPath.includes('.')
    ? relPath.slice(relPath.lastIndexOf('.')).toLowerCase()
    : ''
  const mime = MODULE_MIME[ext]
  // §5 artifact model: prebuilt JS modules ONLY — a `.ts` entry point is the contract
  // violation the suites must see rejected, and anything non-JS is not serveable.
  if (!mime) {
    return notFound(`"${ext || relPath}" is not a servable module artifact (§5.2)`)
  }

  const candidate = resolve(recordRoot, relPath)

  let realFile: string
  let realRoot: string
  try {
    const stats = await stat(candidate)
    if (!stats.isFile()) {
      return notFound('not a file')
    }
    realFile = await realpath(candidate)
    realRoot = await realpath(recordRoot)
  }
  catch {
    return notFound('no such file in the plugin root')
  }
  // Symlink containment: the RESOLVED file must sit under the RESOLVED root.
  // Windows drive letters and short-path casing vary post-realpath — compare
  // case-insensitively there.
  const within = process.platform === 'win32'
    ? realFile.toLowerCase().startsWith(`${realRoot.toLowerCase()}${sep}`)
    : realFile.startsWith(`${realRoot}${sep}`)
  if (!within) {
    return notFound('escaped the plugin root via a link')
  }

  return { ok: true, filePath: realFile, mime }
}
