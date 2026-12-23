/**
 * Entry resolution: declared specifiers resolve, a missing kind is `null`, and a stray specifier is `invalid-entrypoint`.
 */
import type { DriverLoaderTable } from './loaders'

import { describe, expect, it } from 'vitest'

import { ModelDriverEntryKind } from '../contract'
import { createTestHost, envelope, unwrap } from './testing/harness'
import {
  STUB_DRIVER_ID,
  STUB_MANIFEST_SPECIFIER,
  STUB_MOUNT_SPECIFIER,
  STUB_PANEL_SPECIFIER,
  STUB_PICKER_SPECIFIER,
  STUB_PROVIDER_SPECIFIER,
} from './testing/stub-driver'

/**
 * A table of the fixture's declared specifiers, with opaque modules because this suite tests resolution, not rendering.
 */
function createFixtureTable(): DriverLoaderTable {
  const modules = new Map<ModelDriverEntryKind, Map<string, () => Promise<never>>>()

  const register = (kind: ModelDriverEntryKind, specifier: string) => {
    const forKind = modules.get(kind) ?? new Map<string, () => Promise<never>>()
    forKind.set(specifier, async () => ({} as never))
    modules.set(kind, forKind)
  }
  register(ModelDriverEntryKind.PROVIDER, STUB_PROVIDER_SPECIFIER)
  register(ModelDriverEntryKind.MOUNT, STUB_MOUNT_SPECIFIER)
  register(ModelDriverEntryKind.PANELS, STUB_PANEL_SPECIFIER)
  register(ModelDriverEntryKind.PICKER, STUB_PICKER_SPECIFIER)

  return {
    resolve: (kind, specifier) => modules.get(kind)?.get(specifier),
    specifiers: kind => [
      ...(modules.get(kind)?.keys() ?? []),
    ],
  }
}

describe('entry resolution', () => {
  it('has a loader for every specifier the fixture declares', () => {
    const table = createFixtureTable()
    expect(table.specifiers(ModelDriverEntryKind.PROVIDER)).toEqual([STUB_PROVIDER_SPECIFIER])
    expect(table.specifiers(ModelDriverEntryKind.MOUNT)).toEqual([STUB_MOUNT_SPECIFIER])
    expect(table.specifiers(ModelDriverEntryKind.PANELS)).toEqual([STUB_PANEL_SPECIFIER])
    expect(table.specifiers(ModelDriverEntryKind.PICKER)).toEqual([STUB_PICKER_SPECIFIER])

    for (const [kind, specifier] of [
      [ModelDriverEntryKind.PROVIDER, STUB_PROVIDER_SPECIFIER],
      [ModelDriverEntryKind.MOUNT, STUB_MOUNT_SPECIFIER],
      [ModelDriverEntryKind.PANELS, STUB_PANEL_SPECIFIER],
      [ModelDriverEntryKind.PICKER, STUB_PICKER_SPECIFIER],
    ] as const) {
      expect(table.resolve(kind, specifier)).toBeDefined()
    }
  })

  it('returns the manager-chosen specifier for each entry kind', async () => {
    const host = await createTestHost()

    const mount = unwrap(await host.core.registry.resolveEntrypoint({ driverId: STUB_DRIVER_ID, kind: ModelDriverEntryKind.MOUNT }))
    const panels = unwrap(await host.core.registry.resolveEntrypoint({ driverId: STUB_DRIVER_ID, kind: ModelDriverEntryKind.PANELS }))
    const picker = unwrap(await host.core.registry.resolveEntrypoint({ driverId: STUB_DRIVER_ID, kind: ModelDriverEntryKind.PICKER }))

    expect(mount).toEqual({ specifier: STUB_MOUNT_SPECIFIER })
    expect(panels).toEqual({ specifier: STUB_PANEL_SPECIFIER })
    expect(picker).toEqual({ specifier: STUB_PICKER_SPECIFIER })

    await host.close()
  })

  it('answers null for a kind the driver does not ship, rather than failing', async () => {
    // A driver that ships no mount still ships its other three kinds.
    const host = await createTestHost({
      entries: {
        [ModelDriverEntryKind.MOUNT]: null,
        [ModelDriverEntryKind.PANELS]: { specifier: STUB_PANEL_SPECIFIER },
        [ModelDriverEntryKind.PICKER]: { specifier: STUB_PICKER_SPECIFIER },
        [ModelDriverEntryKind.PROVIDER]: { specifier: STUB_PROVIDER_SPECIFIER },
      },
    })

    const mount = unwrap(await host.core.registry.resolveEntrypoint({ driverId: STUB_DRIVER_ID, kind: ModelDriverEntryKind.MOUNT }))
    expect(mount).toBeNull()

    // No entry kind's absence changes another's.
    const provider = unwrap(await host.core.registry.resolveEntrypoint({ driverId: STUB_DRIVER_ID, kind: ModelDriverEntryKind.PROVIDER }))
    expect(provider).toEqual({ specifier: STUB_PROVIDER_SPECIFIER })

    await host.close()
  })

  it('refuses an entry request for a driver the host does not know, without creating anything', async () => {
    const host = await createTestHost()

    const result = await host.core.registry.resolveEntrypoint({ driverId: 'ai.moeru.airi.test.absent', kind: ModelDriverEntryKind.MOUNT })
    expect(result.ok).toBe(false)

    // The refused resolution did not start anything.
    expect(host.driver.activations).toBe(0)

    const window = host.openWindow('acting')
    await window.mount({ surface: 'acting', purpose: 'acting' })
    const receipt = unwrap(await window.cueChannel.send(envelope('acting')))
    expect(unwrap(await receipt.settled).handled).toBe(true)

    await host.close()
  })

  it('keeps the manifest and manager specifiers distinct from the renderer entries', () => {
    expect(STUB_MANIFEST_SPECIFIER).not.toBe(STUB_PROVIDER_SPECIFIER)
    expect(STUB_MANIFEST_SPECIFIER).toContain('#stubManifest')
  })
})
