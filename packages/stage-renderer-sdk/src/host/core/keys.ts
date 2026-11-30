/**
 * The key space of every record the host owns, and the only place a key is defined.
 * - no `local:` prefix; the storage implementation adds its own;
 * - every key lives under {@link HOST_STORAGE_ROOT}, so one prefix scan covers backup and purge;
 * - `.` separates namespaces; each is letters, digits, `_` and `-`; `unstorage` rewrites `/` to `:`.
 */

/** The one prefix the host owns. */
export const HOST_STORAGE_ROOT = 'model-drivers'

/**
 * The root terminated by the separator; never scan the bare root, which would reach a `model-drivers-*` sibling.
 */
export const HOST_STORAGE_KEY_PREFIX = `${HOST_STORAGE_ROOT}.`

/** Every key the host persists, by record kind. */
export const HOST_STORAGE_KEYS = {
  /** The namespace name without a separator, kept for naming and diagnostics; scan with `rootPrefix`. */
  root: HOST_STORAGE_ROOT,
  rootPrefix: HOST_STORAGE_KEY_PREFIX,

  models: `${HOST_STORAGE_ROOT}.models.`,
  model: (modelId: string) => `${HOST_STORAGE_ROOT}.models.${modelId}`,

  profiles: `${HOST_STORAGE_ROOT}.profiles.`,
  profile: (profileId: string) => `${HOST_STORAGE_ROOT}.profiles.${profileId}`,

  prompts: `${HOST_STORAGE_ROOT}.prompt.`,
  prompt: (driverId: string, modelId: string, profileId: string) =>
    `${HOST_STORAGE_ROOT}.prompt.${driverId}.${modelId}.${profileId}`,

  pending: (payloadId: string) => `${HOST_STORAGE_ROOT}.pending.${payloadId}`,
  pendingRoot: `${HOST_STORAGE_ROOT}.pending.`,

  /** Canonical; the legacy `sync-metadata.deleted-models.{id}` keeps being read. */
  deleted: (modelId: string) => `${HOST_STORAGE_ROOT}.deleted.${modelId}`,
  deletedRoot: `${HOST_STORAGE_ROOT}.deleted.`,

  modelMigrationMarker: (modelId: string) => `${HOST_STORAGE_ROOT}.markers.model-migration.${modelId}`,
  modelMigrationMarkers: `${HOST_STORAGE_ROOT}.markers.model-migration.`,
  driverMigrationMarker: (driverId: string) => `${HOST_STORAGE_ROOT}.markers.driver-migration.${driverId}`,
  driverMigrationMarkers: `${HOST_STORAGE_ROOT}.markers.driver-migration.`,

  /** The opaque bundle a driver's `export()` produced; the host never reads inside one. */
  driverBundle: (driverId: string) => `${HOST_STORAGE_ROOT}.driver-bundle.${driverId}`,
  driverBundles: `${HOST_STORAGE_ROOT}.driver-bundle.`,
} as const

/* The driver-scoped prefix is `driverStorageRoot` in the contract package, not a host key. */
