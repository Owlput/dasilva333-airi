/**
 * ZIP layout detection — a port of `stage-ui-spine/src/utils/spine-zip-loader.ts` (lines 97-280).
 *
 * The heuristics are the proven half of the legacy loader and arrive nearly verbatim: skeleton+atlas pairs
 * match on double-stripped basenames, texture pages are read from the atlas body (page names start at column
 * 0, blank line ends the block) with an every-PNG-sibling fallback, and macOS junk never counts as an entry.
 * The one deliberate change: detection *answers* instead of throwing — the probe needs "no pair found" as a
 * data result to refuse an import, and the legacy throw exists only because its caller had no refusal path.
 */

export interface SpineModelLayout {
  /** In-archive path of the skeleton (`.skel` binary or `.json`). */
  skeletonPath: string
  skeletonFormat: 'binary' | 'json'
  /** In-archive path of the texture atlas (`.atlas` or `.atlas.txt`). */
  atlasPath: string
  /** Texture page paths referenced by the atlas body (fallback: same-dir textures). */
  texturePaths: string[]
}

export interface SpineVariantLayout {
  /** Display name from the pair's folder (or the atlas basename at the root). */
  name: string
  layout: SpineModelLayout
  /** The atlas was packed with pre-multiplied alpha (`pma:true` in the page header). */
  premultipliedAlpha: boolean
}

const SKELETON_BINARY_EXT = '.skel'
const SKELETON_JSON_EXT = '.json'
const TEXTURE_EXTS = ['.png', '.webp', '.jpg', '.jpeg']

export const SPINE_AUDIO_EXTENSIONS = ['.wav', '.mp3', '.ogg']

export function extensionOf(path: string): string {
  const base = basename(path)
  const dot = base.lastIndexOf('.')
  return dot === -1
    ? ''
    : base.slice(dot).toLowerCase()
}

export function basename(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  return slash === -1
    ? normalized
    : normalized.slice(slash + 1)
}

export function stripExt(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1
    ? name
    : name.slice(0, dot)
}

export function dirname(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  return slash === -1
    ? ''
    : normalized.slice(0, slash + 1)
}

export function isTexturePath(name: string): boolean {
  const lower = name.toLowerCase()
  return TEXTURE_EXTS.some(ext => lower.endsWith(ext))
}

export function isAtlasPath(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.atlas') || lower.endsWith('.atlas.txt')
}

export function isSkeletonBinaryPath(name: string): boolean {
  return name.toLowerCase().endsWith(SKELETON_BINARY_EXT)
}

export function isSkeletonJsonPath(name: string): boolean {
  const lower = name.toLowerCase()
  if (!lower.endsWith(SKELETON_JSON_EXT))
    return false
  // A package manifest or a plugin settings file sitting in the archive is not a skeleton.
  return !lower.endsWith('package.json') && !lower.endsWith('manifest.json') && !lower.endsWith('model0.json')
}

export function isAudioPath(name: string): boolean {
  const lower = name.toLowerCase()
  return SPINE_AUDIO_EXTENSIONS.some(ext => lower.endsWith(ext))
}

/** `__MACOSX/`, AppleDouble `._*` and `.DS_Store` never describe the model (`spine-zip-loader.ts:275-280`). */
export function isMacOSJunk(path: string): boolean {
  if (!path)
    return false
  const parts = path.split(/[\\/]/)
  return parts.some(p => p === '__MACOSX' || p.startsWith('._') || p === '.DS_Store')
}

/**
 * PMA flag, scanned only over the first page's header block (`spine-zip-loader.ts:194-220`): the editor
 * writes `pma:true` after the filename/size/filter lines, and a deeper scan would false-positive on region
 * property lines. A blank or indented line stays inside the header; the first non-property, non-image line
 * is a region name and ends the scan.
 */
export function detectAtlasPma(atlasText: string): boolean {
  const lines = atlasText.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || line[0] === ' ' || line[0] === '\t')
      continue
    if (!trimmed.includes(':') && !/\.(?:png|webp|jpg|jpeg)$/i.test(trimmed))
      break
    if (trimmed.toLowerCase() === 'pma:true')
      return true
  }
  return false
}

/** Texture pages referenced by an atlas body (`spine-zip-loader.ts:222-266`), with the sibling fallback. */
export function resolveAtlasTextures(atlasPath: string, entries: Record<string, string>, atlasText: Record<string, string>): string[] {
  const allFiles = Object.keys(entries)
  const text = atlasText[atlasPath] ?? ''
  const lines = text.split(/\r?\n/)
  const texturePaths: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line)
      continue
    if (line.trim().length === 0)
      continue
    if (line[0] === ' ' || line[0] === '\t')
      continue
    if (line.includes(':'))
      continue

    const dir = dirname(atlasPath)
    const candidate = `${dir}${line.trim()}`
    if (entries[candidate] !== undefined && isTexturePath(candidate))
      texturePaths.push(candidate)

    while (i + 1 < lines.length && lines[i + 1].length > 0)
      i++
  }

  if (texturePaths.length === 0) {
    const dir = dirname(atlasPath)
    for (const file of allFiles) {
      if (file.startsWith(dir) && isTexturePath(file))
        texturePaths.push(file)
    }
  }

  return texturePaths
}

/**
 * Every skeleton+atlas pair in the archive, as named variants (`spine-zip-loader.ts:133-192`): first pass
 * pairs by double-stripped basename, fallback pass pairs an unmatched atlas with any same-directory skeleton;
 * binary beats JSON both times. The first variant is the primary one.
 */
export function detectSpineVariants(entries: Record<string, string>, atlasText: Record<string, string>): SpineVariantLayout[] {
  const allFiles = Object.keys(entries)
  const atlasCandidates = allFiles.filter(isAtlasPath)
  if (atlasCandidates.length === 0)
    return []

  const variants: SpineVariantLayout[] = []
  const usedAtlases = new Set<string>()

  for (const candidate of atlasCandidates) {
    const baseName = stripExt(stripExt(basename(candidate)))
    const dir = dirname(candidate)

    const binaryPath = `${dir}${baseName}${SKELETON_BINARY_EXT}`
    const jsonPath = `${dir}${baseName}${SKELETON_JSON_EXT}`

    let skeletonPath: string | undefined
    let skeletonFormat: SpineModelLayout['skeletonFormat'] = 'binary'

    if (entries[binaryPath] !== undefined) {
      skeletonPath = binaryPath
      skeletonFormat = 'binary'
    }
    else if (entries[jsonPath] !== undefined) {
      skeletonPath = jsonPath
      skeletonFormat = 'json'
    }

    if (!skeletonPath)
      continue

    usedAtlases.add(candidate)
    variants.push(buildVariant(candidate, skeletonPath, skeletonFormat, entries, atlasText))
  }

  for (const candidate of atlasCandidates) {
    if (usedAtlases.has(candidate))
      continue

    const dir = dirname(candidate)
    const skel = allFiles.find(f => f.startsWith(dir) && isSkeletonBinaryPath(f))
      ?? allFiles.find(f => f.startsWith(dir) && isSkeletonJsonPath(f))
    if (!skel)
      continue

    variants.push(buildVariant(candidate, skel, isSkeletonBinaryPath(skel)
      ? 'binary'
      : 'json', entries, atlasText))
  }

  return variants
}

function buildVariant(
  atlasPath: string,
  skeletonPath: string,
  skeletonFormat: SpineModelLayout['skeletonFormat'],
  entries: Record<string, string>,
  atlasText: Record<string, string>,
): SpineVariantLayout {
  const dir = dirname(atlasPath)
  const baseName = stripExt(stripExt(basename(atlasPath)))
  return {
    name: dir
      ? dir.replace(/\/$/, '').split('/').pop()!
      : baseName,
    layout: {
      skeletonPath,
      skeletonFormat,
      atlasPath,
      texturePaths: resolveAtlasTextures(atlasPath, entries, atlasText),
    },
    premultipliedAlpha: detectAtlasPma(atlasText[atlasPath] ?? ''),
  }
}

/** The atlas page references collapse to bare filenames (`spine-zip-loader.ts:407-432`). */
export function rewriteAtlasPageReferences(atlasText: string, layout: SpineModelLayout, knownPaths: Set<string>): string {
  const dir = dirname(layout.atlasPath)
  const lines = atlasText.split(/\r?\n/)
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || line[0] === ' ' || line[0] === '\t' || line.includes(':')) {
      out.push(line)
      continue
    }

    const candidate = `${dir}${trimmed}`
    // Spine's atlas reader resolves page paths through the AssetManager's prefix, which a blob URL cannot
    // survive; the bare filename is looked up by the patched Downloader instead.
    if ((knownPaths.has(candidate) || layout.texturePaths.includes(candidate)) && isTexturePath(candidate))
      out.push(basename(candidate))
    else
      out.push(line)
  }

  return out.join('\n')
}
