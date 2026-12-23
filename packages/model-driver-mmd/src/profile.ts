/**
 * What an MMD profile *is*: the appearance state the driver owns (D-9, RFC §7.2).
 *
 * AIRI never decomposes a profile. It names a `(modelId, profileId)` pair and this driver decides what that
 * means. For MMD the body is **placement + wardrobe**: the legacy half lived in two colliding window-global
 * stores — `stores/mmd.ts` (`modelOffset`/`modelRotationY`/`scale` default 1) and `stores/view-control.ts`
 * (`position`/`rotationY`/`scale` default 0.1) — over the *same* persisted scale key of AIRI's MMD settings
 * group; the legacy load path preferred the view-control pair because that is the one the drag UI wrote. On the
 * new path this is per `(model, profile)`, which is what it always should have been.
 *
 * Placement units are **scene units of the mount's own camera**, not stage pixels: an MMD model group is scaled
 * by a scalar (PMX rigs are authored ~10× human scale, hence the 0.1 default, `view-control.ts:13-16`) and
 * offset directly in the viewport plane. Absent members mean "the default look", never "zero".
 */

/** The appearance state of one model profile. Every member is optional; absent means "the default". */
export interface MMDProfileBody {
  /**
   * Model-group scale scalar. `0.1` is the view-control default (authored-large rigs); it multiplies the
   * auto-fit camera distance, so it composes with framing rather than replacing it.
   */
  scale?: number
  /** Horizontal offset of the model group, scene units, `+` right. */
  offsetX?: number
  /** Vertical offset of the model group, scene units, `+` up. */
  offsetY?: number
  /** Turntable rotation about the model's vertical axis, degrees (the view converts; see `computeTransform`). */
  rotationY?: number
  /**
   * Material name → opacity in [0, 1]. The wardrobe surface of the format (MMD rigs hide clothes by making
   * them transparent; there are no toggleable mesh nodes the way VRM has). Only material names the loaded
   * model actually has are drawn; unknown names stay in the body and do nothing.
   */
  materialOpacity?: Record<string, number>
  /** A resting expression (logical morph slot) applied after load. */
  expression?: string
  /**
   * Registered VMD name to loop as this profile's idle. Legacy kept one window-global `currentMotion`; per
   * profile is where an idle actually belongs — a confident character and a shy one are different loops.
   */
  idleMotion?: string
  /**
   * Logical morph slot → raw morph name. Per-model because morph spelling differs per rig (ウィンク vs
   * ウインク vs wink) while the slot names are what prompts and cues use — this is the legacy
   * `morph-overrides` map, moved from window-global to where it belongs.
   */
  morphOverrides?: Record<string, string>
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
}

/**
 * Read a stored body into the shape this driver understands.
 *
 * A body may come from this driver's UI, an older build of it, or from a legacy placement record converted at
 * migration (D-9). Every member is optional and out-of-range values clamp: "show it in the default look" beats
 * a crash or a refused cue.
 */
export function normalizeProfileBody(body: unknown): MMDProfileBody {
  if (!body || typeof body !== 'object')
    return {}

  const raw = body as Record<string, unknown>
  const normalized: MMDProfileBody = {}

  const scale = numberOrUndefined(raw.scale)
  if (scale !== undefined)
    normalized.scale = Math.min(2, Math.max(0.01, scale))
  const offsetX = numberOrUndefined(raw.offsetX)
  if (offsetX !== undefined)
    normalized.offsetX = Math.min(20, Math.max(-20, offsetX))
  const offsetY = numberOrUndefined(raw.offsetY)
  if (offsetY !== undefined)
    normalized.offsetY = Math.min(20, Math.max(-20, offsetY))
  const rotationY = numberOrUndefined(raw.rotationY)
  if (rotationY !== undefined)
    normalized.rotationY = Math.min(360, Math.max(-360, rotationY))
  if (typeof raw.expression === 'string' && raw.expression.length > 0)
    normalized.expression = raw.expression
  if (typeof raw.idleMotion === 'string' && raw.idleMotion.length > 0)
    normalized.idleMotion = raw.idleMotion

  const opacity = raw.materialOpacity
  if (opacity && typeof opacity === 'object' && !Array.isArray(opacity)) {
    const materials: Record<string, number> = {}
    for (const [name, value] of Object.entries(opacity as Record<string, unknown>)) {
      const weight = numberOrUndefined(value)
      if (name.length > 0 && weight !== undefined)
        materials[name] = Math.min(1, Math.max(0, weight))
    }
    if (Object.keys(materials).length > 0)
      normalized.materialOpacity = materials
  }

  const overrides = raw.morphOverrides
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    const slots: Record<string, string> = {}
    for (const [slot, name] of Object.entries(overrides as Record<string, unknown>)) {
      if (slot.length > 0 && typeof name === 'string' && name.length > 0)
        slots[slot] = name
    }
    if (Object.keys(slots).length > 0)
      normalized.morphOverrides = slots
  }

  return normalized
}

/** Whether a body changes anything; an empty body is the default look and is not worth a storage write. */
export function isProfileBodyEmpty(body: MMDProfileBody): boolean {
  return body.scale === undefined && body.offsetX === undefined && body.offsetY === undefined
    && body.rotationY === undefined && body.expression === undefined && body.idleMotion === undefined
    && (body.materialOpacity === undefined || Object.keys(body.materialOpacity).length === 0)
    && (body.morphOverrides === undefined || Object.keys(body.morphOverrides).length === 0)
}

/**
 * Whether two bodies describe the same appearance (P3-D29's dirty check).
 *
 * Compared after normalization, member by member, where absent is a value of its own: an explicit `scale: 0.1`
 * and no `scale` draw the same but are different records, and a panel that treated them as equal would refuse to
 * save the record it is showing.
 */
export function isProfileBodyEqual(left: MMDProfileBody, right: MMDProfileBody): boolean {
  const a = normalizeProfileBody(left)
  const b = normalizeProfileBody(right)
  if (a.scale !== b.scale || a.offsetX !== b.offsetX || a.offsetY !== b.offsetY
    || a.rotationY !== b.rotationY || a.expression !== b.expression || a.idleMotion !== b.idleMotion) {
    return false
  }
  for (const member of ['materialOpacity', 'morphOverrides'] as const) {
    const x = a[member] ?? {}
    const y = b[member] ?? {}
    const keys = new Set([
      ...Object.keys(x),
      ...Object.keys(y),
    ])
    for (const key of keys) {
      if (x[key] !== y[key])
        return false
    }
  }
  return true
}

/**
 * The model-group transform one body implies.
 *
 * Pure, so a Node suite can catch a fit that ignores the profile (exactly like VRM's `computeFraming`, whose
 * camera-distance maths this deliberately does not duplicate: MMD auto-fits the *camera* to the mesh bounds and
 * transforms the *group*, so placement and framing compose instead of fighting).
 */
export interface MMDTransform {
  /** Model-group scale scalar. */
  scale: number
  /** Viewport-plane offset in scene units. */
  offsetX: number
  offsetY: number
  /** Rotation about Y in radians (converted from degrees here so the view does no unit maths). */
  rotationY: number
}

export const MMD_DEFAULT_TRANSFORM: MMDTransform = Object.freeze({
  scale: 0.1,
  offsetX: 0,
  offsetY: 0,
  rotationY: 0,
})

export function computeTransform(body?: MMDProfileBody): MMDTransform {
  const normalized = normalizeProfileBody(body ?? {})
  return {
    scale: normalized.scale ?? MMD_DEFAULT_TRANSFORM.scale,
    offsetX: normalized.offsetX ?? MMD_DEFAULT_TRANSFORM.offsetX,
    offsetY: normalized.offsetY ?? MMD_DEFAULT_TRANSFORM.offsetY,
    rotationY: ((normalized.rotationY ?? 0) * Math.PI) / 180,
  }
}
