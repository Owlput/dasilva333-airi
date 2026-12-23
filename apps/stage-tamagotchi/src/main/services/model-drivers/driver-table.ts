/**
 * The static first-party driver table (§4.2 step 1).
 *
 * This table is the *only* place main is allowed to learn about a driver module by literal specifier, and it is
 * deliberately a literal rather than something discovered: main never dynamically imports an unchecked specifier,
 * so a package cannot become executable merely by existing on disk. The declarations are read (and validated)
 * before the managers are loaded, which is what makes "declare before you run" true rather than aspirational.
 *
 * **Since the platform handover (§8.3), Live2D is not here.** It ships as a bundled plugin record; the
 * `model-drivers` hook contributes the same pair through `registry.load`'s unchanged validation, and the app
 * appends `hook.tableEntries()` to this table at composition. What remains is the dev-only stub fixture — it is
 * not a plugin, so its enablement stays the registry's alone (§7.4 parenthetical).
 */
import type { DriverTableEntry } from '@proj-airi/stage-renderer-sdk/host'

import { ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'

import {
  STUB_DRIVER_ID,
  STUB_MANAGER_SPECIFIER,
  STUB_MANIFEST_SPECIFIER,
  STUB_MOUNT_SPECIFIER,
  STUB_PANEL_SPECIFIER,
  STUB_PICKER_SPECIFIER,
  STUB_PROVIDER_SPECIFIER,
} from '../../../shared/model-driver-specifiers'

export function firstPartyDriverTable(options: { includeStub: boolean }): DriverTableEntry[] {
  return [
    ...(options.includeStub
      ? [
          stubDriverEntry(),
        ]
      : []),
  ]
}

function stubDriverEntry(): DriverTableEntry {
  return {
    driverId: STUB_DRIVER_ID,
    manifestSpecifier: STUB_MANIFEST_SPECIFIER,
    managerSpecifier: STUB_MANAGER_SPECIFIER,

    // Both loaders are lazy on purpose: reading the declaration must not also execute the manager module, and
    // a build that never opens the stub route never loads either.
    loadManifest: async () => {
      const fixture = await import('@proj-airi/stage-renderer-sdk/testing')
      return fixture.STUB_MANIFEST
    },

    loadManager: async () => {
      const fixture = await import('@proj-airi/stage-renderer-sdk/testing')
      // Main keeps its own fixture state: the window half has a different one, and they talk only through the
      // manager channel, exactly as a real driver split across processes does.
      return fixture.createStubManagerFactory({
        state: fixture.createStubDriverState(),
        entries: {
          [ModelDriverEntryKind.PROVIDER]: { specifier: STUB_PROVIDER_SPECIFIER },
          [ModelDriverEntryKind.MOUNT]: { specifier: STUB_MOUNT_SPECIFIER },
          [ModelDriverEntryKind.PANELS]: { specifier: STUB_PANEL_SPECIFIER },
          [ModelDriverEntryKind.PICKER]: { specifier: STUB_PICKER_SPECIFIER },
        },
      })
    },
  }
}
