export type { StoredMMDLegacyEntry } from './legacy'
export {
  MMD_CAPABILITIES,
  MMD_DRIVER_ID,
  MMD_IMPORT_SPECIFIER,
  MMD_MANAGER_SPECIFIER,
  MMD_MANIFEST,
  MMD_MOUNT_SPECIFIER,
  MMD_PANELS_SPECIFIER,
  MMD_PICKER_SPECIFIER,
  MMD_PROVIDER_SPECIFIER,
} from './manifest'
/**
 * `@proj-airi/model-driver-mmd`
 *
 * The MMD stage driver (RFC 0002). Split into one entry point per subpath, so each process imports only what
 * it can run:
 *
 * | Subpath | Process | Contains |
 * | :--- | :--- | :--- |
 * | `./manifest` | main, renderer | the static declaration; pure data, no Three and no Vue |
 * | `./manager` | main | `createManager(handle)`, `resolveEntrypoint`, channel routing; DOM-free |
 * | `./provider` | renderer | `startProviderEntry`, storage, probe/import, prompt publication, cue delivery to mounts |
 * | `./mount` | renderer | the MMD Vue component (imports Three, three-stdlib and Ammo) |
 * | `./panels` | renderer | the driver's own settings panels (appearance, motion, render, prompt, capabilities) |
 * | `./picker` | renderer | the driver's own model picker (list and selection of imported models) |
 * | `./import` | renderer | `createImportEntry`, the driver half of the host's model-import panel |
 *
 * This root entry is for code that wants the declaration and the model-row/storage types without pulling in
 * either half's implementation: a panel, a test, or the app's static tables.
 */
export type { MMDProfileBody } from './profile'
export type { StoredMMDPrompt } from './prompt'
export type { MMDCatalogue, MMDRenderer } from './renderer/interface'
export type { MMMountBinding } from './session'
export type { MMDViewSettings } from './settings'

export type { StoredMMD, StoredMMDMotionRecord, StoredMMDMorph, StoredMMDProfile } from './storage'
