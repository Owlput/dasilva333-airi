export type { StoredVRMLegacyEntry } from './legacy'
export {
  VRM_CAPABILITIES,
  VRM_DRIVER_ID,
  VRM_IMPORT_SPECIFIER,
  VRM_MANAGER_SPECIFIER,
  VRM_MANIFEST,
  VRM_MOUNT_SPECIFIER,
  VRM_PANELS_SPECIFIER,
  VRM_PICKER_SPECIFIER,
  VRM_PROVIDER_SPECIFIER,
} from './manifest'
/**
 * `@proj-airi/model-driver-vrm`
 *
 * The VRM stage driver (RFC 0002). Split into one entry point per subpath, so each process imports only what
 * it can run:
 *
 * | Subpath | Process | Contains |
 * | :--- | :--- | :--- |
 * | `./manifest` | main, renderer | the static declaration; pure data, no Three and no Vue |
 * | `./manager` | main | `createManager(handle)`, `resolveEntrypoint`, channel routing; DOM-free |
 * | `./provider` | renderer | `startProviderEntry`, storage, probe/import, prompt publication, cue delivery to mounts |
 * | `./mount` | renderer | the VRM Vue component (imports Three and `@pixiv/three-vrm`) |
 * | `./panels` | renderer | the driver's own settings panels (appearance, motion, render, prompt, capabilities) |
 * | `./picker` | renderer | the driver's own model picker (list and selection of imported models) |
 * | `./import` | renderer | `createImportEntry`, the driver half of the host's model-import panel |
 *
 * This root entry is for code that wants the declaration and the model-row/storage types without pulling in
 * either half's implementation: a panel, a test, or the app's static tables.
 */
export type { VRMFraming, VRMProfileBody } from './profile'
export type { StoredVRMPrompt } from './prompt'
export type { VRMMountBinding } from './session'
export type { VRMViewSettings } from './settings'

export type { StoredVRM, StoredVRMA, StoredVRMAnimation, StoredVRMExpression, StoredVRMProfile } from './storage'
