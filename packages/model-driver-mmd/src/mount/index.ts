/**
 * The mount entry: what the renderer's loader table resolves for `@proj-airi/model-driver-mmd/mount`.
 *
 * A module whose default export is the component, exactly as `RendererMountComponentModule` requires. Kept apart
 * from the provider so starting a driver entry never imports Three or a `.vue` file.
 */
import MMDMount from './MMDMount.vue'

export default MMDMount
