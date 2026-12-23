// §4 — Manifests and declarations. The canonical grammar (§4.1) as a plain
// validator: this trial has no valibot linkage (it is not a workspace package).
// Types-only in the real contract; here the validator doubles as the type.

export const MANIFEST_KIND = 'manifest.plugin.airi.moeru.ai'
export const API_VERSION = 'v1'
export const RUNTIMES = ['default', 'electron', 'node', 'web']

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// Semver 2.0 grammar, per §4.1 ("version is required (semver)").
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*))*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate manifest/announce data against the §4.1 grammar.
 * Returns { ok, status, reasons[] }. `status` is the §4.2 discovery outcome:
 *  - 'ok'           record may load (bytes still gated by policy)
 *  - 'incompatible' unknown apiVersion — bytes never load, listed not dropped
 *  - 'invalid'      grammar violation (empty sdkKeys, bad name/version, ...)
 */
export function validateManifest(data) {
  const reasons = []

  if (!isRecord(data)) {
    return {
      ok: false,
      status: 'invalid',
      reasons: ['manifest is not an object'],
    }
  }

  // §4.2: unknown apiVersion short-circuits to 'incompatible'; other problems
  // are still collected so the record is listed with everything readable.
  const unknownApi = data.apiVersion !== API_VERSION

  if (data.kind !== MANIFEST_KIND) {
    reasons.push(`kind must be "${MANIFEST_KIND}"`)
  }
  if (typeof data.name !== 'string' || !KEBAB.test(data.name)) {
    reasons.push('name must be a kebab-case identifier')
  }
  if (typeof data.version !== 'string' || !SEMVER.test(data.version)) {
    reasons.push('version is required and must be semver')
  }
  if (data.description !== undefined && typeof data.description !== 'string') {
    reasons.push('description must be a string when present')
  }

  // §4.1: entrypoints is a per-runtime map; paths resolve relative to the
  // manifest location (resolution is the source's job, shape is checked here).
  if (data.entrypoints !== undefined) {
    if (!isRecord(data.entrypoints)) {
      reasons.push('entrypoints must be an object')
    }
    else {
      for (const [key, value] of Object.entries(data.entrypoints)) {
        if (!RUNTIMES.includes(key)) {
          reasons.push(`entrypoints: unknown runtime "${key}"`)
        }
        else if (typeof value !== 'string') {
          reasons.push(`entrypoints.${key} must be a string path`)
        }
      }
    }
  }

  // §4.1: sdkKeys is required and non-empty. §4.2: empty -> invalid, listed.
  if (!Array.isArray(data.sdkKeys) || data.sdkKeys.length === 0) {
    reasons.push('sdkKeys is required and non-empty')
  }
  else if (data.sdkKeys.some(key => typeof key !== 'string' || key.length === 0)) {
    reasons.push('sdkKeys entries must be non-empty strings')
  }
  else if (new Set(data.sdkKeys).size !== data.sdkKeys.length) {
    reasons.push('sdkKeys must be unique')
  }

  if (unknownApi) {
    // §4.2: listed if name/version/description are still readable.
    const readable = KEBAB.test(data.name ?? '') && SEMVER.test(data.version ?? '')
    return {
      ok: false,
      status: 'incompatible',
      listed: readable,
      reasons: [`apiVersion must be "${API_VERSION}"`, ...reasons],
    }
  }

  if (reasons.length > 0) {
    return { ok: false, status: 'invalid', reasons }
  }

  return { ok: true, status: 'ok', reasons: [] }
}

/**
 * §9.2 step 2: the bridge announce carries the same identity grammar as a
 * manifest (apiVersion, name, version, sdkKeys) and is validated with the same
 * §4.2 statuses. Announce carries no entrypoints — bridges have no module
 * bytes (§6): entrypoints are ignored if present.
 */
export function validateAnnounce(data) {
  if (!isRecord(data)) {
    return {
      ok: false,
      status: 'invalid',
      reasons: ['announce is not an object'],
    }
  }
  return validateManifest({ ...data, entrypoints: undefined })
}

/**
 * Pick the entrypoint path for a runtime. §4.1 per-runtime map; the fallback
 * chain (runtime -> default) is implementation, and no candidate is a load-time
 * fault (§4.2 lists loadable outcomes only).
 */
export function resolveEntrypointPath(manifest, runtime) {
  return manifest.entrypoints?.[runtime] ?? manifest.entrypoints?.default ?? null
}
