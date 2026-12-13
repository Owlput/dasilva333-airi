/**
 * The module specifiers this build knows, in one place, for both processes.
 *
 * A driver's entry points are named by **strings**: main's table names the manifest and manager specifiers,
 * and the manager names the provider/mount/panels/picker specifiers that the renderer's loader table maps to
 * real modules (§4.7). The two sides must agree, and they cannot import each other's module to find out —
 * main's table has to be static before any driver code runs, and the fixture lives behind a subpath that a
 * production build must not pull in.
 *
 * So the strings live here. Drift is still caught, and caught loudly: the registry refuses a manifest whose
 * `id` or `entry.manager` does not match the table with a readable reason, and the adapter refuses a
 * specifier its loader table does not know as `invalid-entrypoint`.
 *
 * Phase 1 ships the stub driver only. Real drivers arrive one per phase (Phase 3+) and add their specifiers
 * here at the same time as their package, which is the point of a single list. The fixture's specifiers point
 * at the SDK's `./testing` subpath, which is where the stub and its harness live since P1-D27.
 */

/** The fixture's driver id. Matches `STUB_DRIVER_ID` in `@proj-airi/stage-renderer-sdk/testing`. */
export const STUB_DRIVER_ID = 'ai.moeru.airi.test.stub'

export const STUB_MANIFEST_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubManifest'
export const STUB_MANAGER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubManager'
export const STUB_PROVIDER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubProvider'
export const STUB_MOUNT_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubMount'
export const STUB_PANEL_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubPanels'
export const STUB_PICKER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubPicker'

/**
 * The first real driver (Phase 3).
 *
 * These strings are the driver package's subpaths, not the fixture's `#fragment` form: each is an `exports` entry
 * in `@proj-airi/model-driver-live2d/package.json`, and the manager answers exactly these from
 * `resolveEntrypoint`. They are listed here, beside the stub's, so main's static table and the renderer's loader
 * table cannot drift (plan §4.7).
 */
export const LIVE2D_DRIVER_ID = 'ai.moeru.airi.live2d'
export const LIVE2D_MANIFEST_SPECIFIER = '@proj-airi/model-driver-live2d/manifest'
export const LIVE2D_MANAGER_SPECIFIER = '@proj-airi/model-driver-live2d/manager'
export const LIVE2D_PROVIDER_SPECIFIER = '@proj-airi/model-driver-live2d/provider'
export const LIVE2D_MOUNT_SPECIFIER = '@proj-airi/model-driver-live2d/mount'
export const LIVE2D_PANELS_SPECIFIER = '@proj-airi/model-driver-live2d/panels'
export const LIVE2D_PICKER_SPECIFIER = '@proj-airi/model-driver-live2d/picker'
export const LIVE2D_IMPORT_SPECIFIER = '@proj-airi/model-driver-live2d/import'

/**
 * The VRM driver (Phase 3, after Live2D).
 *
 * Same rule as above: these are the package's `exports` subpaths, and `resolveEntrypoint` in
 * `@proj-airi/model-driver-vrm/manager` answers exactly these strings.
 */
export const VRM_DRIVER_ID = 'ai.moeru.airi.vrm'
export const VRM_MANIFEST_SPECIFIER = '@proj-airi/model-driver-vrm/manifest'
export const VRM_MANAGER_SPECIFIER = '@proj-airi/model-driver-vrm/manager'
export const VRM_PROVIDER_SPECIFIER = '@proj-airi/model-driver-vrm/provider'
export const VRM_MOUNT_SPECIFIER = '@proj-airi/model-driver-vrm/mount'
export const VRM_PANELS_SPECIFIER = '@proj-airi/model-driver-vrm/panels'
export const VRM_PICKER_SPECIFIER = '@proj-airi/model-driver-vrm/picker'
export const VRM_IMPORT_SPECIFIER = '@proj-airi/model-driver-vrm/import'

/**
 * The MMD driver (Phase 3, after VRM).
 *
 * Same rule as above: these are the package's `exports` subpaths, and `resolveEntrypoint` in
 * `@proj-airi/model-driver-mmd/manager` answers exactly these strings.
 */
export const MMD_DRIVER_ID = 'ai.moeru.airi.mmd'
export const MMD_MANIFEST_SPECIFIER = '@proj-airi/model-driver-mmd/manifest'
export const MMD_MANAGER_SPECIFIER = '@proj-airi/model-driver-mmd/manager'
export const MMD_PROVIDER_SPECIFIER = '@proj-airi/model-driver-mmd/provider'
export const MMD_MOUNT_SPECIFIER = '@proj-airi/model-driver-mmd/mount'
export const MMD_PANELS_SPECIFIER = '@proj-airi/model-driver-mmd/panels'
export const MMD_PICKER_SPECIFIER = '@proj-airi/model-driver-mmd/picker'
export const MMD_IMPORT_SPECIFIER = '@proj-airi/model-driver-mmd/import'

/**
 * The Spine driver (Phase 3, after MMD).
 *
 * Same rule as above: these are the package's `exports` subpaths, and `resolveEntrypoint` in
 * `@proj-airi/model-driver-spine/manager` answers exactly these strings.
 */
export const SPINE_DRIVER_ID = 'ai.moeru.airi.spine'
export const SPINE_MANIFEST_SPECIFIER = '@proj-airi/model-driver-spine/manifest'
export const SPINE_MANAGER_SPECIFIER = '@proj-airi/model-driver-spine/manager'
export const SPINE_PROVIDER_SPECIFIER = '@proj-airi/model-driver-spine/provider'
export const SPINE_MOUNT_SPECIFIER = '@proj-airi/model-driver-spine/mount'
export const SPINE_PANELS_SPECIFIER = '@proj-airi/model-driver-spine/panels'
export const SPINE_PICKER_SPECIFIER = '@proj-airi/model-driver-spine/picker'
export const SPINE_IMPORT_SPECIFIER = '@proj-airi/model-driver-spine/import'
