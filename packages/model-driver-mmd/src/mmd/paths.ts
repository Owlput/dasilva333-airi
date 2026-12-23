/**
 * Pure path/format rules for MMD packages — no JSZip, no DOM, no Three.
 *
 * These are the rules the loader and the import probe both depend on (extension sniffing, model-file picking,
 * blob-URL extension tagging), extracted so the probe, the view and their tests read one source of truth. The
 * picking order is the legacy extractor's verbatim (`.pmx` beats `.pmd`, shallowest path wins) so an archive
 * that worked in the legacy path works here.
 */

/** ZIP local-file-header magic: "PK\x03\x04" — the same sniff `utils/mmd-loader.ts:34` uses. */
export function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04
}

/** The extensions MMDLoader actually decodes as textures/toons (the extractor's set verbatim). */
export const MMD_TEXTURE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.bmp',
  '.tga',
  '.dds',
  '.spa',
  '.sph',
  '.toon',
] as const

export function extensionOf(path: string): string {
  // The dot must come after the last separator: `v.2/model.pmx` has extension `.pmx`, not `.2/model.pmx`.
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const lastDot = base.lastIndexOf('.')
  return lastDot === -1
    ? ''
    : base.slice(lastDot).toLowerCase()
}

export function basenameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  return slash === -1
    ? normalized
    : normalized.slice(slash + 1)
}

/** The loader format for a path's extension, or `undefined` when it is not a model file. */
export function modelFormatOf(path: string): 'pmx' | 'pmd' | undefined {
  const ext = extensionOf(path)
  return ext === '.pmx'
    ? 'pmx'
    : ext === '.pmd'
      ? 'pmd'
      : undefined
}

/** Archive paths are POSIX-ish but Windows zippers write backslashes; depth counts forward slashes. */
function depthOf(path: string): number {
  return (path.split('/').length - 1)
}

/**
 * Pick the model file from a path list: `.pmx` beats `.pmd`, shallowest path beats deeper, stable otherwise.
 * The rule is the legacy `findModelFile` copied exactly (mmd-zip-extractor.ts:143-159).
 */
export function pickModelPath(paths: readonly string[]): { modelPath: string, format: 'pmx' | 'pmd', siblings: string[] } | undefined {
  const normalized = paths.map(path => path.replace(/\\/g, '/'))
  const models = normalized.filter(path => modelFormatOf(path) !== undefined)
  if (models.length === 0)
    return undefined
  const pmx = models.filter(path => extensionOf(path) === '.pmx')
  // Shallowest wins (the legacy rule); equal depths break by path so the pick survives a reshuffled zip listing.
  const candidates = (pmx.length > 0
    ? pmx
    : models).sort((a, b) => depthOf(a) - depthOf(b) || (a < b
    ? -1
    : a > b
      ? 1
      : 0))
  const chosen = candidates[0]
  const format = modelFormatOf(chosen)
  if (!format)
    return undefined
  return {
    modelPath: chosen,
    format,
    siblings: models.filter(path => path !== chosen),
  }
}

/**
 * Ensure a model URL ends with the extension MMDLoader sniffs for its parser choice.
 *
 * Blob URLs carry none, so the loader throws "Unknown model file extension"; a fragment keeps the fetch
 * working (blob stores ignore fragments) while the sniff reads it. Verbatim from `utils/mmd-loader.ts:156-161`.
 */
export function withModelExtension(url: string, format: 'pmx' | 'pmd'): string {
  const path = url.split(/[?#]/)[0].toLowerCase()
  if (path.endsWith('.pmx') || path.endsWith('.pmd'))
    return url
  return `${url}#airi-model.${format}`
}

/**
 * Resolve a texture request against an archive's extracted URL map.
 *
 * NOTICE: the caller must hand this EVERY request including `blob:`-prefixed ones: MMDLoader prepends the
 * model URL's base to relative texture paths, and an early `blob:` short-circuit silently broke every ZIP
 * texture in the legacy stack (`composables/mmd/loader.ts:29-36`). Only `data:` URIs (embedded toons) pass
 * through untouched. `urls` keys are lowercased archive paths AND their basenames (both mappings so
 * `textures/x.png` and a bare `x.png` resolve).
 */
export function resolveArchiveUrl(
  requested: string,
  modelBlobUrl: string,
  modelFormat: 'pmx' | 'pmd',
  urls: ReadonlyMap<string, string>,
): string {
  if (requested.startsWith('data:'))
    return requested
  if (requested === modelBlobUrl || requested.startsWith(modelBlobUrl))
    return withModelExtension(modelBlobUrl, modelFormat)
  const clean = requested.split(/[?#]/)[0]
  let decoded = clean
  try {
    decoded = decodeURIComponent(clean)
  }
  catch {}
  const normalized = decoded.replace(/\\/g, '/').toLowerCase()
  for (const [path, url] of urls) {
    if (path.includes('/') && normalized.endsWith(path))
      return url
  }
  return urls.get(basenameOf(normalized)) ?? requested
}

/** Index extracted entries by full path and basename (both lowercase, slash-normalized) for {@link resolveArchiveUrl}. */
export function buildArchiveUrlMap(entries: Iterable<{ path: string, url: string }>): Map<string, string> {
  const map = new Map<string, string>()
  for (const { path, url } of entries) {
    const normalized = path.replace(/\\/g, '/').toLowerCase()
    map.set(normalized, url)
    map.set(basenameOf(normalized), url)
  }
  return map
}
