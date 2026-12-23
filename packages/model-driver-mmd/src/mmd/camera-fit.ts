/**
 * Pure camera math: fitting a loaded model into the frame, and NDC-bounds for hit tests.
 *
 * The legacy fit (MMD.vue:382-425) measured BOTH axes — width as well as height — and applied a 1.2 margin;
 * the VRM fit only measured height. Both facts are true of their formats (MMD models squat wide with hair and
 * skirts), so this module ports the MMD fit exactly and keeps it free of any renderer reference.
 */

export interface CameraFitInput {
  /** Model bounds size (world units, after the profile transform). */
  size: { x: number, y: number, z: number }
  /** Model bounds center. */
  center: { x: number, y: number, z: number }
  /** Vertical field of view in degrees. */
  fovDeg: number
  aspect: number
  /** Legacy margin factor: 1.2. */
  margin?: number
}

/**
 * Distance and placement that frame the whole model on both axes.
 * Z-forward placement matches the legacy camera (`position (0, 1, 3)` lookAt origin): the model sits on the
 * ground plane and the camera pulls back along +Z.
 */
export function computeCameraFit(input: CameraFitInput): { x: number, y: number, z: number, near: number, far: number } {
  const margin = input.margin ?? 1.2
  const vFov = (input.fovDeg * Math.PI) / 180
  const halfTan = Math.tan(vFov / 2)
  const fitHeight = halfTan > 0
    ? (input.size.y / 2) / halfTan
    : Number.MAX_SAFE_INTEGER
  const fitWidth = halfTan > 0 && input.aspect > 0
    ? (input.size.x / 2) / (halfTan * input.aspect)
    : Number.MAX_SAFE_INTEGER
  const distance = margin * Math.max(fitHeight, fitWidth, 0.1)
  return {
    x: input.center.x,
    y: input.center.y,
    z: input.center.z + distance,
    near: Math.max(distance / 100, 0.01),
    far: distance * 100,
  }
}

/**
 * The NDC rectangle a box projects to, given anything that can project a point (a camera — or a fake, in tests).
 *
 * The eight corners are projected and enclosed; an occupiesPoint hit test then answers whether a normalized
 * pointer lies inside. Cheap (8 projections) where a per-cue raycast against a skinned mesh is not.
 */
export function projectBoundsToNdc(
  project: (point: { x: number, y: number, z: number }) => { x: number, y: number, z: number },
  min: { x: number, y: number, z: number },
  max: { x: number, y: number, z: number },
): { minX: number, maxX: number, minY: number, maxY: number } | undefined {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) {
        const p = project({ x, y, z })
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y))
          return undefined
        minX = Math.min(minX, p.x)
        maxX = Math.max(maxX, p.x)
        minY = Math.min(minY, p.y)
        maxY = Math.max(maxY, p.y)
      }
    }
  }
  return { minX, maxX, minY, maxY }
}

/** NDC hit test against a projected bounds rect, input in [-1,1] on both axes (y up). */
export function ndcHitsBounds(point: { x: number, y: number }, bounds: { minX: number, maxX: number, minY: number, maxY: number }): boolean {
  return point.x >= bounds.minX && point.x <= bounds.maxX && point.y >= bounds.minY && point.y <= bounds.maxY
}
