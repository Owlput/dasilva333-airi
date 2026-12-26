/**
 * Development stub fixture specifiers only.
 *
 * Production drivers own their manifest, ids, and target entries inside their
 * packages. Their runtime URLs come from the plugin platform; no driver package
 * specifier belongs in an app-side table. The stub is a dev-only fixture and is
 * not a plugin record, so its specifiers remain here for the fixture loaders.
 */
export const STUB_DRIVER_ID = 'ai.moeru.airi.test.stub'

export const STUB_MANIFEST_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubManifest'
export const STUB_MANAGER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubManager'
export const STUB_PROVIDER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubProvider'
export const STUB_MOUNT_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubMount'
export const STUB_PANEL_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubPanels'
export const STUB_PICKER_SPECIFIER = '@proj-airi/stage-renderer-sdk/testing#stubPicker'
