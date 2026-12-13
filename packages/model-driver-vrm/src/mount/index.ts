/**
 * The mount entry: what the renderer's loader table resolves for `@proj-airi/model-driver-vrm/mount`.
 *
 * A module whose default export is the component, exactly as `RendererMountComponentModule` requires. Kept apart
 * from the provider so starting a driver entry never imports Three or a `.vue` file.
 */
import VRMMount from './VRMMount.vue'

export default VRMMount
