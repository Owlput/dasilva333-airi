/**
 * Atlas rescaling for resized texture pages — a verbatim port of `Model.vue`'s `patchAtlasText` (1042-1118).
 *
 * The Spine runtime trusts the atlas `size:` line for texture proportions; when a page was recompressed or
 * trimmed after export, every `bounds:`/`offsets:` number must move by the page's ratio or regions slice the
 * wrong pixels. The detection of a page block (non-indented, no `:` and no `,`) and the rounding rules ship
 * unchanged — this whole function is the reason the legacy path renders edited atlases at all. The text is
 * written back into the driver's in-memory atlas (`rawData`), never into the stored ZIP: the archive is the
 * user's bytes (D5).
 */

export interface AtlasPageDimensions {
  width: number
  height: number
}

export function patchAtlasText(
  atlasText: string,
  actualDimensions: Record<string, AtlasPageDimensions>,
): string {
  const lines = atlasText.split(/\r?\n/)
  const patchedLines: string[] = []

  let scaleX = 1
  let scaleY = 1
  let currentActualWidth = 0
  let currentActualHeight = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    // Page block header: the image filename line.
    if (trimmed.length > 0 && line[0] !== ' ' && line[0] !== '\t' && !trimmed.includes(':') && !trimmed.includes(',')) {
      const dim = actualDimensions[trimmed]
      if (dim) {
        currentActualWidth = dim.width
        currentActualHeight = dim.height
      }
      else {
        currentActualWidth = 0
        currentActualHeight = 0
      }
      patchedLines.push(line)
      continue
    }

    if (trimmed.startsWith('size:')) {
      const parts = trimmed.substring(5).split(',')
      if (parts.length === 2) {
        const currentTextureWidth = Number.parseInt(parts[0])
        const currentTextureHeight = Number.parseInt(parts[1])
        if (currentActualWidth > 0 && currentActualHeight > 0 && (currentTextureWidth !== currentActualWidth || currentTextureHeight !== currentActualHeight)) {
          scaleX = currentActualWidth / currentTextureWidth
          scaleY = currentActualHeight / currentTextureHeight
          patchedLines.push(`size:${currentActualWidth},${currentActualHeight}`)
          continue
        }
      }
      patchedLines.push(line)
      continue
    }

    if (scaleX !== 1 || scaleY !== 1) {
      if (trimmed.startsWith('bounds:')) {
        const parts = trimmed.substring(7).split(',')
        if (parts.length === 4) {
          const x = Math.round(Number.parseInt(parts[0]) * scaleX)
          const y = Math.round(Number.parseInt(parts[1]) * scaleY)
          const w = Math.round(Number.parseInt(parts[2]) * scaleX)
          const h = Math.round(Number.parseInt(parts[3]) * scaleY)
          patchedLines.push(`${line.substring(0, line.indexOf('bounds:'))}bounds:${x},${y},${w},${h}`)
          continue
        }
      }
      if (trimmed.startsWith('offsets:')) {
        const parts = trimmed.substring(8).split(',')
        if (parts.length === 4) {
          const x = Math.round(Number.parseInt(parts[0]) * scaleX)
          const y = Math.round(Number.parseInt(parts[1]) * scaleY)
          const w = Math.round(Number.parseInt(parts[2]) * scaleX)
          const h = Math.round(Number.parseInt(parts[3]) * scaleY)
          patchedLines.push(`${line.substring(0, line.indexOf('offsets:'))}offsets:${x},${y},${w},${h}`)
          continue
        }
      }
    }

    patchedLines.push(line)
  }

  return patchedLines.join('\n')
}

/** The `size:` lines as authored, keyed by bare page filename — what to measure textures against. */
export function parseAtlasDeclaredSizes(atlasText: string): Record<string, AtlasPageDimensions> {
  const sizes: Record<string, AtlasPageDimensions> = {}
  const lines = atlasText.split(/\r?\n/)
  let currentPage: string | undefined
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || line[0] === ' ' || line[0] === '\t')
      continue
    if (!trimmed.includes(':') && !trimmed.includes(',')) {
      currentPage = trimmed
      continue
    }
    if (trimmed.startsWith('size:') && currentPage) {
      const parts = trimmed.substring(5).split(',')
      if (parts.length === 2) {
        const width = Number.parseInt(parts[0])
        const height = Number.parseInt(parts[1])
        if (Number.isFinite(width) && Number.isFinite(height))
          sizes[currentPage] = { width, height }
      }
    }
  }
  return sizes
}
