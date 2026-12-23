/**
 * `model0.json` — the Trickball-style sidecar some Spine exports carry (`Model.vue:312-334, 452-487`).
 *
 * Only two members describe things the driver honours: `options.scale_factor` (scene-type models need it to
 * fit — a layout fact, not an opinion) and the `hit_areas`/`motions`/`sounds` vocabulary, which belongs to
 * the tactile interaction engine. The engine is **deferred with the hit-area capability** (manifest
 * `hitAreas: false`, same ruling as VRM/MMD), so the parse records these members for the model row — the
 * capabilities panel can say the model *has* them — while nothing acts on them yet. Malformed sidecars
 * degrade to "absent", exactly like the legacy loader's catch-all.
 */

export interface SpineModel0 {
  /** `options.scale_factor` when a positive finite number; scene-type models set it ≠ 1. */
  scaleFactor?: number
  /** Declared hit-area names (spring/pull/tap metadata is retained, not interpreted). */
  hitAreaNames: string[]
  /** Declared motion keys (`tap_head` etc.), retained for the future tactile engine. */
  motionKeys: string[]
  /** Members this driver read but does not yet use, for honest capability reporting. */
  unused: string[]
}

export function isSceneTypeModel(model: SpineModel0 | undefined): boolean {
  return model?.scaleFactor !== undefined && model.scaleFactor !== 1
}

export function parseModel0(text: string | undefined): SpineModel0 | undefined {
  if (text === undefined)
    return undefined

  let root: Record<string, unknown>
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return undefined
    root = parsed as Record<string, unknown>
  }
  catch {
    return undefined
  }

  const options = typeof root.options === 'object' && root.options !== null
    ? root.options as Record<string, unknown>
    : {}
  const rawFactor = options.scale_factor
  const scaleFactor = typeof rawFactor === 'number' && Number.isFinite(rawFactor) && rawFactor > 0
    ? rawFactor
    : undefined

  const hitAreas = Array.isArray(root.hit_areas)
    ? root.hit_areas as Array<{ name?: unknown }>
    : []
  const hitAreaNames = hitAreas
    .filter(area => typeof area?.name === 'string' && (area.name as string).length > 0)
    .map(area => area.name as string)

  const motions = typeof root.motions === 'object' && root.motions !== null
    ? root.motions as Record<string, unknown>
    : {}
  const motionKeys = Object.keys(motions)

  const unused: string[] = []
  if (root.sounds !== undefined)
    unused.push('sounds')
  if (root.physics !== undefined)
    unused.push('physics')
  if (Array.isArray(root.cameras))
    unused.push('cameras')
  for (const key of Object.keys(root)) {
    if (![
      'options',
      'hit_areas',
      'motions',
      'sounds',
      'physics',
      'cameras',
    ].includes(key)) {
      unused.push(key)
    }
  }

  return {
    scaleFactor,
    hitAreaNames,
    motionKeys,
    unused: unused.sort(),
  }
}
