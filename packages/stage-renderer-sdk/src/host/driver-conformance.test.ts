/**
 * §10.1 for the driver destination: the kit runs against the REAL lane — real
 * `createDriversSdkHook` over a real `createDriverRegistry` (fake window/mount
 * ports; nothing transport-shaped is exercised by these items) — and against
 * two sabotaged destinations that must FAIL the kit, proving it is not vacuous.
 */

import type { HostLogger, ModelDriverDependencies } from '../contract'
import type { RendererHostPort } from './core/registry'
import type { DriverContributionHarness } from './driver-conformance'
import type { DriversSdkHookOptions } from './drivers-sdk-hook'

import { describe, expect, it } from 'vitest'

import { ModelDriverEntryKind, RendererRequestRefusal as Refusal } from '../contract'
import { createMountRegistry } from './core/mounts'
import { createDriverRegistry } from './core/registry'
import { assertDriverContribution, driverKitManifest, driverKitNamespace, kitDriverId } from './driver-conformance'
import { createDriversSdkHook } from './drivers-sdk-hook'

const silentLogger: HostLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

const frozenRendererHost: RendererHostPort = {
  liveWindows: () => [],
  ensureBackgroundWindow: async () => null,
  openProviderEntry: async () => ({ ok: false, reason: Refusal.WINDOW_UNAVAILABLE }),
}

function realLane(options?: DriversSdkHookOptions) {
  const handle = createDriversSdkHook(silentLogger, options)
  const registry = createDriverRegistry({
    // The kit battery never asks the registry to reach a renderer; an empty real
    // registry is inert (`requestRenderer` refuses, no windows exist).
    mounts: createMountRegistry(),
    rendererHost: frozenRendererHost,
    logger: silentLogger,
  })

  const harness: DriverContributionHarness = {
    install: (address, namespace, id) => handle.hook.onHandoffInProcess(namespace, { address, id }),
    // The record pair the platform hands the hook; disable keys on the address alone
    // (drivers-sdk-hook onDisable never reads `id`), so the harness carries null.
    withdraw: address => handle.hook.onDisable({ address, id: null }),
    // Production order, mirrored: the platform hands off BEFORE the host service
    // exists, and the registry is bound when its one-shot `load` fixes the table.
    load: async () => {
      await registry.load(handle.tableEntries())
      handle.bind(registry)
    },
    sourced: () => handle.contributions().map(entry => entry.address),
    known: driverId => registry.isKnown(driverId),
    enabled: driverId => registry.isEnabled(driverId),
    valid: () => {
      const driverId = kitDriverId('driver')
      return {
        address: `kit:${driverId}`,
        driverId,
        namespace: driverKitNamespace(driverKitManifest({ id: driverId })),
      }
    },
    junk: () => ({
      address: `kit:junk-${kitDriverId('junk')}`,
      namespace: { note: 'right shape, no contribution' },
    }),
    staleApi: () => {
      const driverId = kitDriverId('stale')
      return {
        address: `kit:${driverId}`,
        driverId,
        namespace: driverKitNamespace(driverKitManifest({
          id: driverId,
          contractVersion: { major: 99, minor: 0, patch: 0 },
        })),
      }
    },
    // No `hanging` maker: this lane's install path buffers before load and flips a flag
    // after it — no await boundary at all. §10.1 defers the timeout item to lanes that
    // have one; the platform core's hook-budget suite owns the guard itself.
  }

  return { handle, registry, harness }
}

describe('assertDriverContribution (§10.1)', () => {
  it('the real hook+registry lane passes the battery', async () => {
    const { harness } = realLane()
    await expect(assertDriverContribution(harness)).resolves.toBeUndefined()
  })

  it('the hook pins the §8.2 identity assertion itself', async () => {
    const { handle } = realLane()
    const driverId = kitDriverId('mismatch')
    await expect(handle.hook.onHandoffInProcess(
      driverKitNamespace(driverKitManifest({ id: driverId })),
      { address: 'kit:mismatch', id: 'ai.moeru.airi.kit.other' },
    )).rejects.toThrow(/carries driver id/)
  })

  it('two records cannot own one driver id', async () => {
    const { handle } = realLane()
    const driverId = kitDriverId('shared')
    const namespace = driverKitNamespace(driverKitManifest({ id: driverId }))
    await handle.hook.onHandoffInProcess(namespace, { address: 'kit:first', id: driverId })
    await expect(handle.hook.onHandoffInProcess(
      namespace,
      { address: 'kit:second', id: driverId },
    )).rejects.toThrow(/already contributed/)
  })

  it('registers a driver handed off after registry.load', async () => {
    const { handle, registry } = realLane()
    await registry.load(handle.tableEntries())
    handle.bind(registry)
    const driverId = kitDriverId('late')

    await handle.hook.onHandoffInProcess(
      driverKitNamespace(driverKitManifest({ id: driverId })),
      { address: `kit:${driverId}`, id: driverId },
    )

    expect(registry.isKnown(driverId)).toBe(true)
    expect(registry.isEnabled(driverId)).toBe(true)
    expect(registry.get(driverId)).toBeDefined()
    expect(registry.listDrivers().some(driver => driver.driverId === driverId)).toBe(true)
  })

  it('refuses to register a late id that nests inside an existing driver id', async () => {
    const { handle, registry } = realLane()
    const outerId = kitDriverId('outer')
    await handle.hook.onHandoffInProcess(
      driverKitNamespace(driverKitManifest({ id: outerId })),
      { address: `kit:${outerId}`, id: outerId },
    )
    await registry.load(handle.tableEntries())
    handle.bind(registry)
    const innerId = `${outerId}.inner`

    await handle.hook.onHandoffInProcess(
      driverKitNamespace(driverKitManifest({ id: innerId })),
      { address: `kit:${innerId}`, id: innerId },
    )

    expect(registry.isKnown(innerId)).toBe(false)
    expect(registry.rejections().some(rejection => rejection.driverId === innerId)).toBe(true)
    expect(registry.isKnown(outerId)).toBe(true)
  })

  it('lets the host resolve a manager\'s plugin-relative runtime entrypath', async () => {
    const { handle, registry } = realLane({
      resolveEntrypointSpecifier: ({ specifier }) => `airi-plugin://local/token/${specifier.slice(2)}`,
    })
    const driverId = kitDriverId('relative')
    const manifest = driverKitManifest({ id: driverId })
    await handle.hook.onHandoffInProcess({
      manifest,
      createManager: async () => ({
        deliver: async () => ({
          ok: false,
          error: { code: 'internal', message: 'kit stub manager delivers nothing' },
        }),
        listModels: async () => ({ ok: true, value: [] }),
        resolveEntrypoint: async () => ({
          ok: true,
          value: { specifier: './panels.mjs' },
        }),
        onModelsChanged: () => () => {},
      }) as never,
    }, { address: `kit:${driverId}`, id: driverId })
    await registry.load(handle.tableEntries())

    const resolved = await registry.resolveEntrypoint({
      driverId,
      kind: ModelDriverEntryKind.PANELS,
    })

    expect(resolved).toEqual({
      ok: true,
      value: { specifier: 'airi-plugin://local/token/panels.mjs' },
    })
  })

  it('uses the new contribution pair when a driver is re-enabled after disable', async () => {
    const { handle, registry } = realLane()
    const driverId = kitDriverId('reenable')
    const manifest = driverKitManifest({ id: driverId })
    const address = `kit:${driverId}`
    const created: number[] = []
    const namespace = (version: number) => {
      const base = driverKitNamespace(manifest)
      const createManager = base.createManager as (handle: unknown) => Promise<unknown>
      return {
        ...base,
        createManager: async (handle: unknown) => {
          created.push(version)
          return await createManager(handle)
        },
      }
    }

    await handle.hook.onHandoffInProcess(namespace(1), { address, id: driverId })
    await registry.load(handle.tableEntries())
    handle.bind(registry)
    expect(created).toEqual([1])

    await handle.hook.onDisable({ address, id: null })
    expect(registry.isEnabled(driverId)).toBe(false)
    await handle.hook.onHandoffInProcess(namespace(2), { address, id: driverId })

    expect(registry.isEnabled(driverId)).toBe(true)
    expect(registry.get(driverId)).toBeDefined()
    expect(created).toEqual([1, 2])
  })

  it('forwards the plugin platform dependency context into createManager', async () => {
    const { handle, registry } = realLane()
    const driverId = kitDriverId('dependencies')
    const manifest = driverKitManifest({ id: driverId })
    const inferenceProxy = { invoke: async () => 'proxied' }
    const dependencies = {
      get: <T>(name: string) => (name === 'inference-proxy' ? inferenceProxy : undefined) as T | undefined,
      require: <T>(name: string) => {
        if (name !== 'inference-proxy')
          throw new Error(`Plugin dependency "${name}" was not provided`)
        return inferenceProxy as T
      },
      has: (name: string) => name === 'inference-proxy',
    } satisfies ModelDriverDependencies
    const received: Array<ModelDriverDependencies | undefined> = []
    const base = driverKitNamespace(manifest)
    const createManager = base.createManager as (handle: unknown, dependencies?: ModelDriverDependencies) => Promise<unknown>
    await handle.hook.onHandoffInProcess({
      ...base,
      createManager: async (factoryHandle: unknown, injected?: ModelDriverDependencies) => {
        received.push(injected)
        return await createManager(factoryHandle, injected)
      },
    }, { address: `kit:${driverId}`, id: driverId }, { dependencies })

    await registry.load(handle.tableEntries())

    expect(received).toEqual([dependencies])
  })
})

describe('kit sabotage lanes (the battery is not vacuous)', () => {
  it('a destination that records a junk hand-off as installed fails the kit', async () => {
    const { handle, harness } = realLane()
    const sabotaged: DriverContributionHarness = {
      ...harness,
      // sabotage: whatever arrives is BUFFERED as a contribution — a forged valid
      // pair under the junk address — so `sourced()` claims an address that earned it.
      install: async (address, namespace, id) => {
        const pair = (namespace as { manifest?: unknown })?.manifest !== undefined && id !== null
          ? { namespace, id }
          : {
              namespace: driverKitNamespace(driverKitManifest({
                id: kitDriverId('forged'),
              })),
              id: null as string | null,
            }
        await handle.hook.onHandoffInProcess(pair.namespace, { address, id: pair.id })
      },
    }
    await expect(assertDriverContribution(sabotaged)).rejects.toThrow(/conformance/)
  })

  it('a destination whose disable is a no-op fails the kit', async () => {
    const { harness } = realLane()
    const sabotaged: DriverContributionHarness = {
      ...harness,
      withdraw: async () => {},
    }
    await expect(assertDriverContribution(sabotaged)).rejects.toThrow(/conformance/)
  })
})
