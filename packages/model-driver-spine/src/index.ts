/**
 * `@proj-airi/model-driver-spine`
 *
 * The Spine stage driver (RFC 0002). Split into one entry point per subpath, so each process imports only
 * what it can run:
 *
 * | Subpath | Process | Contains |
 * | :--- | :--- | :--- |
 * | `./manifest` | main, renderer | the static declaration; pure data, no spine-webgl and no Vue |
 * | `./manager` | main | `createManager(handle)`, `resolveEntrypoint`, channel routing; DOM-free |
 * | `./provider` | renderer | `startProviderEntry`, storage, probe/import, prompt publication, cue delivery to mounts |
 * | `./mount` | renderer | the Spine Vue component (imports the spine-webgl runtimes and JSZip) |
 * | `./panels` | renderer | the driver's own settings panels (appearance, motion, render, prompt, capabilities) |
 * | `./picker` | renderer | the driver's own model picker (list and selection of imported models) |
 * | `./import` | renderer | `createImportEntry`, the driver half of the host's model-import panel |
 * | `./locales` | renderer | the driver's own message trees, merged into the host i18n at startup |
 *
 * This root entry is for code that wants the declaration and the model-row/storage types without pulling in
 * either half's implementation: a panel, a test, or the app's static tables.
 */
export type { StoredSpineLegacyEntry } from './legacy'
export {
  SPINE_CAPABILITIES,
  SPINE_DRIVER_ID,
  SPINE_IMPORT_SPECIFIER,
  SPINE_MANAGER_SPECIFIER,
  SPINE_MANIFEST,
  SPINE_MOUNT_SPECIFIER,
  SPINE_PANELS_SPECIFIER,
  SPINE_PICKER_SPECIFIER,
  SPINE_PROVIDER_SPECIFIER,
} from './manifest'
export type { SpineProfileBody } from './profile'
export type { StoredSpinePrompt } from './prompt'
export type { SpineCatalogue, SpineRenderer } from './renderer/interface'
export type { SpineMountBinding } from './session'
export type { SpineViewSettings } from './settings'
export type { SpineVariantLayout } from './spine/layout'
export type { SpineModel0 } from './spine/model0'

export type { StoredSpine, StoredSpineAnimation, StoredSpineProfile } from './storage'
