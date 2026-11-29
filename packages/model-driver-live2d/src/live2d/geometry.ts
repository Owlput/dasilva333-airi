/**
 * The arithmetic an inspection tool needs about a Cubism model, kept away from PIXI and from the DOM.
 *
 * Everything here is a pure function over arrays the core model hands out (`vertexUvs`, `parentIndices`,
 * `constantFlags`), which is deliberate: the rest of the authoring half touches a live renderer and a canvas, so this is
 * the only part of it a Node test can prove. The three questions are "where does this drawable paint", "in what order and
 * with what blend is it drawn", and "which parts are inside this part".
 */

/**
 * Where a drawable paints on its atlas, normalized `0..1` with the origin at the atlas's top-left corner.
 *
 * The box is what an inspector outlines and what a region edit is fitted into. Cubism's UVs and the sampler that reads
 * them agree on that origin — the model draws correctly with these very numbers — so a box drawn onto the atlas image
 * is where the drawable's pixels are.
 */
export interface Live2DUvRect {
  x: number
  y: number
  width: number
  height: number
}

/** How a drawable is composited. The core sets at most one of the two blend bits. */
export type Live2DBlend = 'normal' | 'additive' | 'multiplicative'

/**
 * `constantFlags` bits, from the core's own `Utils`.
 *
 * Read here rather than through `Live2DCubismCore.Utils`: this module must not need the global core script, and the bit
 * values are part of the core's format rather than of a particular SDK build.
 */
const BLEND_ADDITIVE = 1 << 0
const BLEND_MULTIPLICATIVE = 1 << 1
/** Double-sided. Only the top of the pair matters to an inspector: a culled drawable is still listed. */
export const FLAG_DOUBLE_SIDED = 1 << 2
/** The mask inverts: the drawable is drawn *outside* its clipping masks rather than inside them. */
export const FLAG_INVERTED_MASK = 1 << 3

/**
 * The blend a drawable is drawn with.
 *
 * Additive is checked first because that is the order the core's own `getDrawableBlendMode` checks them, and a hand-made
 * bitfield with both bits should read the way the renderer draws it rather than the way a comment says.
 */
export function blendOf(constantFlags: number): Live2DBlend {
  if ((constantFlags & BLEND_ADDITIVE) !== 0)
    return 'additive'
  if ((constantFlags & BLEND_MULTIPLICATIVE) !== 0)
    return 'multiplicative'
  return 'normal'
}

/**
 * The bounding box of one drawable's UVs, or `undefined` when it has none worth drawing.
 *
 * A drawable's UVs are `[u0, v0, u1, v1, …]`, two floats per vertex, and the box is their extent rather than the shape —
 * which is enough to say "this mesh paints *here*", the thing a texture editor needs and the thing a per-triangle
 * outline would be far too much UI for. A pair that is not finite is skipped rather than poisoning the box; a
 * zero-area box is refused, because it names no pixels to highlight or repaint.
 */
export function uvBounds(uvs: Float32Array | readonly number[] | undefined): Live2DUvRect | undefined {
  if (!uvs || uvs.length < 2)
    return undefined

  let minU = Number.POSITIVE_INFINITY
  let minV = Number.POSITIVE_INFINITY
  let maxU = Number.NEGATIVE_INFINITY
  let maxV = Number.NEGATIVE_INFINITY

  // `length - 1` so a truncated array (an odd number of floats) drops its last half-pair instead of reading past it.
  for (let offset = 0; offset + 1 < uvs.length; offset += 2) {
    const u = uvs[offset]
    const v = uvs[offset + 1]
    if (!Number.isFinite(u) || !Number.isFinite(v))
      continue
    if (u < minU)
      minU = u
    if (u > maxU)
      maxU = u
    if (v < minV)
      minV = v
    if (v > maxV)
      maxV = v
  }

  if (!Number.isFinite(minU) || !Number.isFinite(minV))
    return undefined

  const width = maxU - minU
  const height = maxV - minV
  if (width <= 0 || height <= 0)
    return undefined

  return { x: minU, y: minV, width, height }
}

/**
 * One part and every part nested inside it, by index, in the order they are met.
 *
 * The core only stores a parent per part, so "the whole group" is a walk down. Both guards matter: a part whose parent
 * index points at itself (or into a cycle) would loop forever, and a parent index outside the array is a model the core
 * would not have parsed — either way the walk stops rather than recursing until the stack dies.
 */
export function subtreeOf(index: number, parents: Int32Array | readonly number[]): number[] {
  if (index < 0 || index >= parents.length)
    return []

  const children = new Map<number, number[]>()
  for (let child = 0; child < parents.length; child += 1) {
    const parent = parents[child]
    if (parent < 0 || parent === child || parent >= parents.length)
      continue
    const siblings = children.get(parent) ?? []
    siblings.push(child)
    children.set(parent, siblings)
  }

  const collected: number[] = []
  const seen = new Set<number>()
  const pending = [index]
  while (pending.length > 0) {
    const current = pending.shift() as number
    if (seen.has(current))
      continue
    seen.add(current)
    collected.push(current)
    pending.push(...children.get(current) ?? [])
  }
  return collected
}
