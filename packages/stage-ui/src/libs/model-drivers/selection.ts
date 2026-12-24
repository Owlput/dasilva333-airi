import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

import { DriverStatus, ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'

/**
 * Whether this host can offer a driver-owned model picker.
 *
 * Only an enabled driver's declared PICKER entry counts. A host state alone is not
 * enough: a driver may be registered without a picker, and a window may have no adapter.
 */
export async function hasDriverModelPicker(
  adapter: Pick<ModelDriverAdapter, 'hostState' | 'resolveEntrypoint'> | undefined,
): Promise<boolean> {
  if (!adapter)
    return false

  try {
    const state = await adapter.hostState()
    const enabledDrivers = state.drivers.filter(driver => driver.status === DriverStatus.ENABLED)
    const pickers = await Promise.all(enabledDrivers.map(driver => adapter.resolveEntrypoint({
      driverId: driver.driverId,
      kind: ModelDriverEntryKind.PICKER,
    })))

    return pickers.some(result => result.ok && result.value !== null)
  }
  catch {
    return false
  }
}
