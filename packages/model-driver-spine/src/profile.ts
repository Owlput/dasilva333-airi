/**
 * What a Spine profile *is*: the appearance state the driver owns (D-9, RFC §7.2).
 *
 * The legacy half lived in a window-global Pinia store, one key per concept (`current-animation`,
 * `current-skin`, `current-variant`, `position`, `scale`, `animation-speed`) under the spine settings tree —
 * window-global placement that every card shared. The body below is what those keys should have been:
 * per `(model, profile)` state, including the two axes no other format has — **variant** (which outfit of
 * the same ZIP draws) and **skin** (which named attachment set of the loaded skeleton draws).
 *
 * Placement units are **canvas-buffer pixels**, with percent strings allowed (`"12%"` of the buffer's own
 * axis) exactly like the legacy `xOffset`/`yOffset` props, because a 2D skeleton's origin is defined by the
 * canvas it draws into. Absent members mean "the default look", never "zero".
 */

/** The appearance state of one model profile. Every member is optional; absent means "the default". */
export interface SpineProfileBody {
  /**
   * User scale multiplier on top of the model0 `scale_factor` (which the view applies itself — it is a
   * layout fact of the asset, not a preference). Legacy default 1; the drag UI ranged 0.01–3.
   */
  scale?: number
  /** Horizontal offset in canvas-buffer px, or a percent string of the buffer width, `+` right. */
  offsetX?: number | string
  /** Vertical offset in canvas-buffer px, or a percent string of the buffer height, `+` down (screen space). */
  offsetY?: number | string
  /**
   * The variant (outfit folder) of this ZIP to draw. Absent means the primary — the first pair the layout
   * detection found — which is what an un-edited import shows. Switching is a view reload, not an import.
   */
  variant?: string
  /**
   * Skin name within the active variant. The view resolves `Normal`/first as a *display* fallback but never
   * writes it back (the legacy rule, `Model.vue:898`): an unset skin means "whatever the model defaults to".
   */
  skin?: string
  /** The animation looping on the idle track (legacy `current-animation.name`, default `idle`). */
  idle?: string
  /**
   * Idle **cycle** — animation names rotated through at random instead of one fixed loop (`Model.vue:824`).
   * Stored as bare names; the host's `spine:` prefixed format is unpacked before it gets here.
   */
  idleAnimations?: string[]
  /** Skeleton-time multiplier applied to every track update (legacy `animation-speed`, default 1). */
  animationSpeed?: number
  /** A resting emotion (AIRI key) played over the idle after load. */
  expression?: string
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
}

const PERCENT_RE = /^-?\d+(?:\.\d+)?%$/

function offsetOrUndefined(value: unknown): number | string | undefined {
  if (typeof value === 'string') {
    return PERCENT_RE.test(value.trim())
      ? value.trim()
      : undefined
  }
  const parsed = numberOrUndefined(value)
  return parsed === undefined
    ? undefined
    : Math.min(20_000, Math.max(-20_000, parsed))
}

/**
 * Read a stored body into the shape this driver understands.
 *
 * A body may come from this driver's UI, an older build of it, or a legacy record converted at migration
 * (D-9). Every member is optional and out-of-range values clamp: "show it in the default look" beats a crash.
 */
export function normalizeProfileBody(body: unknown): SpineProfileBody {
  if (!body || typeof body !== 'object')
    return {}

  const raw = body as Record<string, unknown>
  const normalized: SpineProfileBody = {}

  const scale = numberOrUndefined(raw.scale)
  if (scale !== undefined)
    normalized.scale = Math.min(10, Math.max(0.01, scale))

  const offsetX = offsetOrUndefined(raw.offsetX)
  if (offsetX !== undefined)
    normalized.offsetX = offsetX
  const offsetY = offsetOrUndefined(raw.offsetY)
  if (offsetY !== undefined)
    normalized.offsetY = offsetY

  if (typeof raw.variant === 'string' && raw.variant.length > 0)
    normalized.variant = raw.variant
  if (typeof raw.skin === 'string' && raw.skin.length > 0)
    normalized.skin = raw.skin
  if (typeof raw.idle === 'string' && raw.idle.length > 0)
    normalized.idle = raw.idle
  if (typeof raw.expression === 'string' && raw.expression.length > 0)
    normalized.expression = raw.expression

  if (Array.isArray(raw.idleAnimations)) {
    const names = raw.idleAnimations
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
      .map(name => name.startsWith('spine:')
        ? name.slice('spine:'.length)
        : name)
      .filter(name => name.length > 0)
    if (names.length > 0)
      normalized.idleAnimations = names
  }

  const speed = numberOrUndefined(raw.animationSpeed)
  if (speed !== undefined)
    normalized.animationSpeed = Math.min(4, Math.max(0.1, speed))

  return normalized
}

/** Whether a body changes anything; an empty body is the default look and is not worth a storage write. */
export function isProfileBodyEmpty(body: SpineProfileBody): boolean {
  return body.scale === undefined && body.offsetX === undefined && body.offsetY === undefined
    && body.variant === undefined && body.skin === undefined && body.idle === undefined
    && body.expression === undefined && body.animationSpeed === undefined
    && (body.idleAnimations === undefined || body.idleAnimations.length === 0)
}

/**
 * Whether two bodies describe the same appearance (P3-D29's dirty check).
 *
 * Compared after normalization, member by member, where absent is a value of its own: an explicit
 * `scale: 1` and no `scale` draw the same but are different records, and a panel that treated them as equal
 * would refuse to save the record it is showing.
 */
export function isProfileBodyEqual(left: SpineProfileBody, right: SpineProfileBody): boolean {
  const a = normalizeProfileBody(left)
  const b = normalizeProfileBody(right)
  if (a.scale !== b.scale || a.offsetX !== b.offsetX || a.offsetY !== b.offsetY
    || a.variant !== b.variant || a.skin !== b.skin || a.idle !== b.idle
    || a.expression !== b.expression || a.animationSpeed !== b.animationSpeed) {
    return false
  }
  const x = a.idleAnimations ?? []
  const y = b.idleAnimations ?? []
  return x.length === y.length && x.every((name, index) => name === y[index])
}

/** The placement inputs the view feeds `computePlacement` (pose-fit), with defaults filled in. */
export function profilePlacement(body?: SpineProfileBody): { scale: number, offsetX: number | string, offsetY: number | string } {
  const normalized = normalizeProfileBody(body ?? {})
  return {
    scale: normalized.scale ?? 1,
    offsetX: normalized.offsetX ?? 0,
    offsetY: normalized.offsetY ?? 0,
  }
}
