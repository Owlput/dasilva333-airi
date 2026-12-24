import type { DriverInfo, ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

import { ContractFailureCode, DriverStatus, ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it, vi } from 'vitest'

import { hasDriverModelPicker } from './selection'

function driver(status: DriverStatus, driverId = 'vrm'): DriverInfo {
  return { driverId, name: driverId, status, hasManager: true }
}

function lookup(
  drivers: DriverInfo[],
  resolveEntrypoint: ModelDriverAdapter['resolveEntrypoint'],
): Pick<ModelDriverAdapter, 'hostState' | 'resolveEntrypoint'> {
  return {
    hostState: async () => ({
      drivers,
      rows: {},
      rowsUpdatedAt: {},
      rejections: [],
      legacyRetention: {},
      backgroundWindowStarted: false,
    }),
    resolveEntrypoint,
  }
}

describe('driver model picker availability', () => {
  it('is absent without a driver host', async () => {
    await expect(hasDriverModelPicker(undefined)).resolves.toBe(false)
  })

  it('requires an enabled driver with a picker entrypoint', async () => {
    const resolveEntrypoint: ModelDriverAdapter['resolveEntrypoint'] = vi.fn(async () => ({
      ok: true as const,
      value: { specifier: '@proj-airi/model-driver-vrm/picker' },
    }))

    await expect(hasDriverModelPicker(lookup([driver(DriverStatus.ENABLED)], resolveEntrypoint))).resolves.toBe(true)
    expect(resolveEntrypoint).toHaveBeenCalledWith({
      driverId: 'vrm',
      kind: ModelDriverEntryKind.PICKER,
    })
  })

  it('does not count a disabled driver', async () => {
    const resolveEntrypoint: ModelDriverAdapter['resolveEntrypoint'] = vi.fn(async () => ({
      ok: true as const,
      value: { specifier: '@proj-airi/model-driver-vrm/picker' },
    }))

    await expect(hasDriverModelPicker(lookup([driver(DriverStatus.DISABLED)], resolveEntrypoint))).resolves.toBe(false)
    expect(resolveEntrypoint).not.toHaveBeenCalled()
  })

  it('treats a successful null resolution as no picker', async () => {
    const resolveEntrypoint: ModelDriverAdapter['resolveEntrypoint'] = async () => ({ ok: true, value: null })

    await expect(hasDriverModelPicker(lookup([driver(DriverStatus.ENABLED)], resolveEntrypoint))).resolves.toBe(false)
  })

  it('treats picker resolution failures as unavailable', async () => {
    const resolveEntrypoint: ModelDriverAdapter['resolveEntrypoint'] = async () => ({
      ok: false,
      error: { code: ContractFailureCode.INVALID_ENTRYPOINT, message: 'No picker' },
    })

    await expect(hasDriverModelPicker(lookup([driver(DriverStatus.ENABLED)], resolveEntrypoint))).resolves.toBe(false)
  })
})
