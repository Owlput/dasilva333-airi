/**
 * The renderer's loader table (§4.7 step 4).
 *
 * First-party drivers now arrive as runtime module URLs from the plugin host,
 * so this table carries only the development stub fixture. The adapter tries
 * the table first and then accepts the runtime URL forms; no driver package
 * specifier belongs here.
 */
import type { DriverEntryModuleLoader, DriverLoaderTable, ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'

import { ModelDriverEntryKind as EntryKind } from '@proj-airi/stage-renderer-sdk'

import {
  STUB_MOUNT_SPECIFIER,
  STUB_PANEL_SPECIFIER,
  STUB_PICKER_SPECIFIER,
  STUB_PROVIDER_SPECIFIER,
} from '../../../shared/model-driver-specifiers'

/** The fixture's renderer components, loaded lazily so a production build never fetches them. */
function stubComponents() {
  return import('@proj-airi/stage-renderer-sdk/testing/components')
}

/**
 * The development fixture table. `includeStub` is `import.meta.env.DEV` at the
 * one call site: a production renderer bundle must not carry the fixture.
 */
export function createDriverLoaderTable(options: { includeStub: boolean }): DriverLoaderTable {
  const modules = new Map<ModelDriverEntryKind, Map<string, DriverEntryModuleLoader>>()

  const register = (kind: ModelDriverEntryKind, specifier: string, load: DriverEntryModuleLoader) => {
    const forKind = modules.get(kind) ?? new Map<string, DriverEntryModuleLoader>()
    forKind.set(specifier, load)
    modules.set(kind, forKind)
  }

  if (options.includeStub) {
    register(EntryKind.PROVIDER, STUB_PROVIDER_SPECIFIER, () => import('./stub-entry'))
    register(EntryKind.MOUNT, STUB_MOUNT_SPECIFIER, async () => (await stubComponents()).stubMountModule)
    register(EntryKind.PANELS, STUB_PANEL_SPECIFIER, async () => (await stubComponents()).stubPanelsModule)
    register(EntryKind.PICKER, STUB_PICKER_SPECIFIER, async () => (await stubComponents()).stubPickerModule)
  }

  return {
    resolve: (kind, specifier) => modules.get(kind)?.get(specifier),
    specifiers: kind => [
      ...(modules.get(kind)?.keys() ?? []),
    ],
  }
}

/** The table every window in a development build uses. */
// `?.` because `import.meta.env` only exists under Vite: a plain Node import of this module (a script, or a test
// runner that does not use Vite's define) must see "not a dev build" rather than throw.
export const driverLoaders: DriverLoaderTable = createDriverLoaderTable({ includeStub: import.meta.env?.DEV ?? false })
