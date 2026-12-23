/**
 * Placement and framing maths — pure halves of `Model.vue:727-802` and `spine-preview.ts`.
 *
 * Two consumers, one source of truth: the live view positions the skeleton with `computePlacement` (the
 * legacy transform, including the model0 scene-type switch where the camera sits at (0,0) and the skeleton
 * is dragged so its bounding-box centre lands in view), and the preview path fits a measured bounding box
 * into the portrait tile with `portraitFit`. The canvas buffer size (not CSS size) is the input the legacy
 * code used (`canvas.value.width`), and percentage offsets resolve against it.
 */
export interface SpinePlacement {
  x: number
  y: number
  scale: number
}

export interface SkeletonDataBounds {
  x: number
  y: number
  width: number
  height: number
}

const PREVIEW_EDGE = 0.01

/** Percent-string offsets (`"12%"`) resolve against the canvas buffer; anything unparseable is 0. */
export function resolveOffset(offset: number | string | undefined, extent: number): number {
  if (offset === undefined)
    return 0
  if (typeof offset === 'string' && offset.endsWith('%')) {
    const parsed = (Number.parseFloat(offset) / 100) * extent
    return Number.isNaN(parsed)
      ? 0
      : parsed
  }
  const parsed = Number(offset)
  return Number.isNaN(parsed)
    ? 0
    : parsed
}

/**
 * `applyTransformFromStore`, as data (`Model.vue:727-778`): effective scale is the model0
 * `scale_factor` times the user scale; scene-type models (factor ≠ 1) center the data bounding box with a
 * bottom pad of 5% of canvas height, character models stay root-relative.
 */
export function computePlacement(input: {
  canvasWidth: number
  canvasHeight: number
  bounds: SkeletonDataBounds
  scaleFactor: number
  userScale: number
  offsetX: number | string
  offsetY: number | string
}): SpinePlacement {
  const w = input.canvasWidth
  const h = input.canvasHeight
  const effectiveScale = input.scaleFactor * input.userScale
  const bbCenterX = input.bounds.x + input.bounds.width / 2
  const bottomPadY = h * 0.05

  const parsedX = resolveOffset(input.offsetX, w)
  const parsedY = resolveOffset(input.offsetY, h)

  if (input.scaleFactor !== 1) {
    return {
      x: -bbCenterX * effectiveScale + parsedX,
      // Camera is centered at (0,0): visible Y runs -h/2..h/2.
      y: -h / 2 + bottomPadY - input.bounds.y * effectiveScale + parsedY,
      scale: effectiveScale,
    }
  }

  return { x: parsedX, y: parsedY, scale: effectiveScale }
}

/** Skin pick (`Model.vue:890-921`): requested → `Normal` → first; the fallback is never written back. */
export function resolveSkinName(skins: string[], requested: string | undefined): string | undefined {
  if (requested && skins.includes(requested))
    return requested
  if (skins.includes('Normal'))
    return 'Normal'
  if (skins.includes('default'))
    return 'default'
  return skins[0]
}

export const PREVIEW_WIDTH = 512
export const PREVIEW_HEIGHT = 768
/** Frames before capture: one is the setup pose; the default animation must move once (`Model.vue:641`). */
export const PREVIEW_SETTLE_FRAMES = 15
/** Fit padding factors (preview util): skeleton→viewport, then cropped→portrait page. */
export const PREVIEW_FIT_PADDING = 0.86
export const PREVIEW_PAGE_PADDING = 0.88
export const PREVIEW_TIMEOUT_MS = 30_000

/**
 * Bounds to frame (`spine-preview.ts:216-227, 486-503`): a measured box wins; a zero-size or degenerate one
 * (width ≤ 0) falls back to the anchor estimate — center x, y at 35% of the viewport, size from the skeleton
 * data height when known.
 */
export function framingBounds(
  measured: { x: number, y: number, width: number, height: number } | undefined,
  fallback: { viewportWidth: number, viewportHeight: number, skeletonHeight?: number },
): { x: number, y: number, width: number, height: number } {
  if (measured && measured.width > 0 && measured.height > 0 && Number.isFinite(measured.width) && Number.isFinite(measured.height))
    return measured
  const height = fallback.skeletonHeight && fallback.skeletonHeight > 0
    ? fallback.skeletonHeight
    : fallback.viewportHeight
  return {
    x: fallback.viewportWidth / 2,
    y: fallback.viewportHeight * 0.35 - height / 2,
    width: PREVIEW_EDGE,
    height,
  }
}

/** Uniform fit of a box into a viewport with padding, clamped (preview `scale` rule: 0.01–10). */
export function fitScale(boxWidth: number, boxHeight: number, viewportWidth: number, viewportHeight: number, padding = PREVIEW_FIT_PADDING): number {
  if (boxWidth <= 0 || boxHeight <= 0)
    return 1
  const scale = Math.min((viewportWidth * padding) / boxWidth, (viewportHeight * padding) / boxHeight)
  return Math.min(Math.max(scale, PREVIEW_EDGE), 10)
}

/** Where to draw a cropped image on the portrait page, centered (`spine-preview.ts:537-557`). */
export function portraitFit(srcWidth: number, srcHeight: number, targetWidth = PREVIEW_WIDTH, targetHeight = PREVIEW_HEIGHT, padding = PREVIEW_PAGE_PADDING) {
  const scale = Math.min((targetWidth * padding) / srcWidth, (targetHeight * padding) / srcHeight)
  const drawW = srcWidth * scale
  const drawH = srcHeight * scale
  return {
    scale,
    drawX: (targetWidth - drawW) / 2,
    drawY: (targetHeight - drawH) / 2,
    drawW,
    drawH,
  }
}

/** Head-pose model height estimate (`Model.vue:1155`), for the speech-bubble anchor. */
export function modelHeightPx(cssHeight: number, skeletonDataHeight: number, scaleY: number): number {
  return Math.max(140, Math.min(cssHeight * 0.9, (skeletonDataHeight || 500) * Math.abs(scaleY || 1)))
}

/**
 * The variant whose skeleton path a stored layout names, or the first (the primary) — variant switching is a
 * view reload keyed by name, and the record's `variants[]` order is the ZIP's detection order.
 */
export function pickVariantByName<T extends { name: string }>(variants: T[], name: string | undefined): T | undefined {
  if (variants.length === 0)
    return undefined
  if (name === undefined || name === '')
    return variants[0]
  return variants.find(variant => variant.name === name) ?? variants[0]
}

export type { SpineModelLayout } from './layout'
