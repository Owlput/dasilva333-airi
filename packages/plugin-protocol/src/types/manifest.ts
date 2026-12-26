import { array, check, literal, minLength, object, omit, optional, pipe, regex, string } from 'valibot'

/**
 * Canonical manifest grammar (docs/design-plugin-architecture.md §4.1).
 *
 * Types-only by contract: no platform imports, no execution. This package is
 * the single home of the grammar; the plugin SDK re-ships it from its types
 * entry, and discovery sources validate against it before any bytes load.
 */

export const PLUGIN_MANIFEST_KIND = 'manifest.plugin.airi.moeru.ai'
export const PLUGIN_API_VERSION = 'v1'
/**
 * The manifest file name a plugin folder is discovered by (§8.1, §4.3).
 * Discovery looks for exactly this file; anything else in the folder is the
 * plugin's own business.
 */
export const PLUGIN_MANIFEST_FILENAME = 'airi_plugin_manifest.json'

export const PLUGIN_RUNTIMES = ['default', 'electron', 'electron-main', 'electron-renderer', 'node', 'web'] as const
export type PluginRuntime = typeof PLUGIN_RUNTIMES[number]

// §4.1: `name` is a human-facing display label — kebab-case, no uniqueness
// guarantee anywhere. Identity is `id`; names may repeat across records (§4.5).
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// §4.1: `version` is required semver (2.0.0 grammar).
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*))*))?(?:\+([0-9a-z-]+(?:\.[0-9a-z-]+)*))?$/i

const nonEmptyString = pipe(string(), minLength(1))

/**
 * Names the host dependency container must provide before this plugin's SDK
 * hooks are called. Declarations are names only: the host owns the values and
 * their lifetime, so they are neither serializable nor versioned here.
 */
export const pluginDependenciesSchema = pipe(
  array(nonEmptyString),
  check((names: string[]) => new Set(names).size === names.length, 'dependencies entries must be unique'),
)

/**
 * §4.1 `entrypoints`: per-runtime map; paths resolve relative to the manifest
 * location (resolution is the source's job — §5.3, §5.1 — the shape is
 * checked here). Optional: a record without a resolvable entrypoint faults
 * at load, it is not invalid.
 */
export const pluginEntrypointsSchema = object({
  'default': optional(nonEmptyString),
  'electron': optional(nonEmptyString),
  'electron-main': optional(nonEmptyString),
  'electron-renderer': optional(nonEmptyString),
  'node': optional(nonEmptyString),
  'web': optional(nonEmptyString),
})

export interface PluginEntrypoints {
  'default'?: string
  'electron'?: string
  'electron-main'?: string
  'electron-renderer'?: string
  'node'?: string
  'web'?: string
}

/**
 * §4.1 grammar. Notes:
 * - `id` is the machine identity (enablement key, hand-off addressing,
 *   registry key). Optional in the grammar: a record whose `id` is absent is
 *   addressed by its source path — that is not an invalidation (§4.5).
 * - unknown `apiVersion` fails this schema like any other grammar violation;
 *   `incompatible` is not a platform state (§4.2) — the discovery layer reads
 *   the raw `apiVersion` off the record for UIs that distinguish the reason.
 */
export const manifestV1Schema = object({
  apiVersion: literal(PLUGIN_API_VERSION),
  kind: literal(PLUGIN_MANIFEST_KIND),
  id: optional(nonEmptyString),
  name: pipe(nonEmptyString, regex(KEBAB_CASE, 'name must be a kebab-case display label')),
  version: pipe(nonEmptyString, regex(SEMVER, 'version must be semver')),
  description: optional(string()),
  entrypoints: optional(pluginEntrypointsSchema),
  dependencies: optional(pluginDependenciesSchema),
  sdkKeys: pipe(
    array(nonEmptyString),
    minLength(1),
    // §4.1: the declared SDK keys must be unique; duplicates are a grammar
    // failure (the same key declared twice cannot carry distinct meaning).
    check((keys: string[]) => {
      // §4.1: the declared SDK keys must be unique; duplicates are a grammar
      // failure (the same key declared twice cannot carry distinct meaning).
      return new Set(keys).size === keys.length
    }, 'sdkKeys entries must be unique'),
  ),
})

export interface ManifestV1 {
  apiVersion: typeof PLUGIN_API_VERSION
  kind: typeof PLUGIN_MANIFEST_KIND
  /**
   * Opaque, stable, author-chosen machine identity (§4.1). When absent, the
   * record is addressed by its source path (§4.5).
   */
  id?: string
  /** Human-facing display label; kebab-case; duplicates are legal (§4.5). */
  name: string
  /** Semver, required. */
  version: string
  description?: string
  /** Per-runtime entrypoint map; paths relative to the manifest location. Optional: shape-checked when present. */
  entrypoints?: PluginEntrypoints
  /** Host dependency names required before an in-process SDK hook receives the plugin. */
  dependencies?: string[]
  /** Required, non-empty: the SDK keys the plugin hooks (§4.1). */
  sdkKeys: string[]
}

/**
 * §9.2 step 2: a bridge announcement carries the same identity grammar as a
 * manifest, minus `entrypoints` — bridges have no module bytes (§6).
 *
 * Announce-time outcomes are rejections, not listed records (§4.5, §9.2);
 * this schema is the shared grammar the hub validates against in the bridge
 * pass.
 */
export const announceV1Schema = pipe(
  omit(manifestV1Schema, ['entrypoints', 'dependencies']),
  // §4.5: a bridge has no source path to fall back to, so `id` is required at
  // announce time — the interface says it, and the grammar enforces it.
  check(value => typeof value.id === 'string' && value.id.length > 0, 'id is required for announcements (§4.5)'),
)

/** Bridge announcements carry no in-process dependency names. */
export interface AnnounceV1 {
  apiVersion: typeof PLUGIN_API_VERSION
  kind: typeof PLUGIN_MANIFEST_KIND
  /** Required for announcements: a bridge has no source path to fall back to (§4.5). */
  id: string
  name: string
  version: string
  description?: string
  sdkKeys: string[]
}
