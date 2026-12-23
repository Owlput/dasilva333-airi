/**
 * The stub fixture's renderer entry modules, as the loader table resolves them. A subpath of its own
 * because they import `vue`, while `./testing` must stay runnable in plain Node.
 */
import type { ModelPickerComponentModule } from '../../contract/components'
import type { RendererMountComponentModule } from '../../contract/renderer-mount'
import type { DriverPanelsModule } from '../loaders'

import { STUB_PANEL_DECLARATIONS, StubMountComponent, StubPickerComponent } from './stub-components'

/** What `STUB_MOUNT_SPECIFIER` resolves to: the mount component the host mounts. */
export const stubMountModule: RendererMountComponentModule = { default: StubMountComponent }

/** What `STUB_PANEL_SPECIFIER` resolves to. */
export const stubPanelsModule: DriverPanelsModule = {
  declarations: () => STUB_PANEL_DECLARATIONS,
}

/** What `STUB_PICKER_SPECIFIER` resolves to. */
export const stubPickerModule: ModelPickerComponentModule = { default: StubPickerComponent }

export { STUB_PANEL_DECLARATIONS, StubMountComponent, StubPanelComponent, StubPickerComponent } from './stub-components'
