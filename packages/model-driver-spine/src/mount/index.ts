/**
 * The mount entry: what the renderer's loader table resolves for `@proj-airi/model-driver-spine/mount`.
 *
 * A module whose default export is the component, exactly as `RendererMountComponentModule` requires. Kept
 * apart from the provider so starting a driver entry never imports a spine runtime or a `.vue` file.
 */
import SpineMount from './SpineMount.vue'

export default SpineMount
