/**
 * What a VRM profile *is*: the appearance state the driver owns (D-9, RFC §7.2).
 *
 * AIRI never decomposes a profile. It names a `(modelId, profileId)` pair and this driver decides what that
 * means. For VRM that answer is **the outfit replacement**: the legacy `AiriOutfit` was `{ scale, offsetX,
 * offsetY, hiddenMeshes, expression }` applied onto `modules.displayModelId`'s model — on the new path the same
 * idea arrives as a profile body, and the migration handover converts the legacy outfits per profile (D-9: the
 * host never interprets them, the driver does).
 *
 * Placement units are *fractions of the model's own height*, not stage pixels: the legacy positioning store is a
 * window-global CSS-pixel vocabulary that only the old scene understood, and a driver that owns its camera owns
 * its placement space. Absent members mean "the default look", never "zero".
 */

/** The appearance state of one model profile. Every member is optional; absent means "the default". */
export interface VRMProfileBody {
  /** Multiplier on the auto-framed model distance. `1` is the fitted shot, `2` zooms in. */
  scale?: number
  /** Horizontal offset of the look-at point, fraction of model height, `+` right. */
  offsetX?: number
  /** Vertical offset of the look-at point, fraction of model height, `+` down (eye level is ~-0.4). */
  offsetY?: number
  /** Turntable rotation about the model's vertical axis, degrees. */
  rotationY?: number
  /**
   * Mesh (node) name → visible. Only names the record lists as toggleable are honoured; unknown names are kept
   * in the body (a model edited against a newer scan may name meshes this load lacks) but draw nothing.
   */
  meshVisibility?: Record<string, boolean>
  /** An expression applied after load, so a profile can carry a resting face. */
  expression?: string
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
}

/**
 * Read a stored body into the shape this driver understands.
 *
 * A body may come from this driver's UI, an older build of it, or from a legacy outfit converted at migration
 * (D-9). Every member is optional and out-of-range values clamp: "show it in the default look" beats a crash or
 * a refused cue.
 */
export function normalizeProfileBody(body: unknown): VRMProfileBody {
  if (!body || typeof body !== 'object')
    return {}

  const raw = body as Record<string, unknown>
  const normalized: VRMProfileBody = {}

  const scale = numberOrUndefined(raw.scale)
  if (scale !== undefined)
    normalized.scale = Math.min(4, Math.max(0.25, scale))
  const offsetX = numberOrUndefined(raw.offsetX)
  if (offsetX !== undefined)
    normalized.offsetX = Math.min(2, Math.max(-2, offsetX))
  const offsetY = numberOrUndefined(raw.offsetY)
  if (offsetY !== undefined)
    normalized.offsetY = Math.min(2, Math.max(-2, offsetY))
  const rotationY = numberOrUndefined(raw.rotationY)
  if (rotationY !== undefined)
    normalized.rotationY = Math.min(360, Math.max(-360, rotationY))
  if (typeof raw.expression === 'string' && raw.expression.length > 0)
    normalized.expression = raw.expression

  const visibility = raw.meshVisibility
  if (visibility && typeof visibility === 'object' && !Array.isArray(visibility)) {
    const meshes: Record<string, boolean> = {}
    for (const [name, visible] of Object.entries(visibility as Record<string, unknown>)) {
      if (name.length > 0 && typeof visible === 'boolean')
        meshes[name] = visible
    }
    if (Object.keys(meshes).length > 0)
      normalized.meshVisibility = meshes
  }

  return normalized
}

/** Whether a body changes anything; an empty body is the default look and is not worth a storage write. */
export function isProfileBodyEmpty(body: VRMProfileBody): boolean {
  return body.scale === undefined && body.offsetX === undefined && body.offsetY === undefined
    && body.rotationY === undefined && body.expression === undefined
    && (body.meshVisibility === undefined || Object.keys(body.meshVisibility).length === 0)
}

/**
 * Whether two bodies describe the same appearance (P3-D29's dirty check).
 *
 * Compared after normalization, member by member, where absent is a value of its own: an explicit `scale: 1` and
 * no `scale` draw the same but are different records, and a panel that treated them as equal would refuse to save
 * the record it is showing.
 */
export function isProfileBodyEqual(left: VRMProfileBody, right: VRMProfileBody): boolean {
  const a = normalizeProfileBody(left)
  const b = normalizeProfileBody(right)
  if (a.scale !== b.scale || a.offsetX !== b.offsetX || a.offsetY !== b.offsetY
    || a.rotationY !== b.rotationY || a.expression !== b.expression) {
    return false
  }
  const aMeshes = a.meshVisibility ?? {}
  const bMeshes = b.meshVisibility ?? {}
  const names = new Set([
    ...Object.keys(aMeshes),
    ...Object.keys(bMeshes),
  ])
  for (const name of names) {
    if (aMeshes[name] !== bMeshes[name])
      return false
  }
  return true
}

/**
 * The camera framing one body implies, given the loaded model's metrics.
 *
 * Pure, so a Node suite can catch a fit that ignores the profile's scale or places the look-at outside the
 * model, exactly like live2d's `computeFit`. The distance formula mirrors the legacy loader's default framing
 * (see `packages/stage-ui-three/src/composables/vrm/core.ts`): a third of the model height must fill a 40° fov,
 * so `z = (height/3) / tan(20°)`; the profile then scales that distance and shifts the look-at by fractions of
 * the height. `pivot` is the head-anchored centre the loader computed.
 */
export interface VRMFraming {
  /** Distance from the pivot along the (rotated) facing direction. */
  distance: number
  /** The point the camera looks at, in model-local space. */
  lookAt: { x: number, y: number, z: number }
  /** Rotation about Y in radians (converted from degrees here so the view does no unit maths). */
  rotationY: number
}

export function computeFraming(input: {
  /** Model height in world units from the loader's bounds. */
  height: number
  /** Head-anchored centre from the loader. */
  pivot: { x: number, y: number, z: number }
  body?: VRMProfileBody
}): VRMFraming {
  const body = normalizeProfileBody(input.body ?? {})
  const height = Math.max(0.001, input.height)
  // The same 40°-of-framing maths as the legacy loader: one third of the height fills the vertical fov.
  const base = (height / 3) / Math.tan((40 / 2) * Math.PI / 180)
  return {
    distance: base * (body.scale ?? 1),
    lookAt: {
      x: input.pivot.x + (body.offsetX ?? 0) * height,
      y: input.pivot.y + (body.offsetY ?? 0) * height,
      z: input.pivot.z,
    },
    rotationY: ((body.rotationY ?? 0) * Math.PI) / 180,
  }
}
