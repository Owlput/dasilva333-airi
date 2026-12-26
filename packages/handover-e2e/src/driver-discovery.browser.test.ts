import type { BundledPluginEntry } from '@proj-airi/plugin-sdk/plugin-host'
import type { ServedPluginsSource } from '@proj-airi/plugin-sdk/plugin-host/web'
/**
 * Production first-party driver plugins discovered from URLs in a real browser.
 *
 * This imports the same source factory stage-web boot uses. The static listing is generated
 * by the runtime builder in `/runtime-drivers/index.json`; discovery must therefore produce
 * ordinary served plugin records with real artifact paths, not a separate in-memory table.
 */
import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

import { createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { ModelDriverEntryKind, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'

import { ensureRecords } from '../../../apps/stage-web/src/libs/plugin-bundled-records'
import { createBundledRuntimePluginSource } from '../../../apps/stage-web/src/libs/runtime-plugin-source'

async function loadCubismCore(baseUrl: string): Promise<void> {
  if (Reflect.get(globalThis, 'Live2DCubismCore') !== undefined)
    return
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = `${baseUrl}/live2d/live2dcubismcore.min.js`
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('the Cubism core fixture failed to load'))
    document.head.append(script)
  })
}

let platform: ReturnType<typeof createPlatform>
let drivers: ReturnType<typeof createDriversSdkHook>
let host: Awaited<ReturnType<typeof createInProcessHost>>
let adapter: ModelDriverAdapter
let source: ServedPluginsSource

function record(address: string) {
  return platform.view().find(entry => entry.address === address)
}

function driverEntries() {
  return source.entries().filter((entry) => {
    const manifest = entry.manifest as { sdkKeys?: unknown } | null
    return Array.isArray(manifest?.sdkKeys) && manifest.sdkKeys.includes('model-drivers')
  })
}

beforeAll(async () => {
  const fixtures = await commands.getFixtures()
  await loadCubismCore(fixtures.baseUrl)

  platform = createPlatform({ store: null })
  drivers = createDriversSdkHook({ info: () => {}, warn: () => {} })
  await platform.registerSdkHook('model-drivers', drivers.hook)
  source = createBundledRuntimePluginSource()
  platform.addSource(source)
  await platform.start()

  host = await createInProcessHost()
  drivers.bind(host.service.registry)
})

afterAll(async () => {
  adapter?.dispose()
  await host?.close()
})

describe('the production first-party driver plugin listing on the real platform', () => {
  it('discovers four served records from index.json, bundled-enabled and with no bytes run', () => {
    const listed = driverEntries()
    expect(listed.map(entry => entry.slug).sort()).toEqual(['live2d', 'mmd', 'spine', 'vrm'])

    for (const entry of listed) {
      expect(entry.manifest, entry.slug).toMatchObject({
        id: entry.address,
        entrypoints: { web: `runtime-${entry.slug}-driver.mjs` },
        sdkKeys: ['model-drivers'],
      })

      const discovered = record(entry.address)
      const manifest = discovered?.manifest as BundledPluginEntry['manifest'] | undefined
      expect(discovered?.category, entry.slug).toBe('bundled')
      expect(discovered?.state, entry.slug).toBe('enabled')
      expect(discovered?.path, entry.slug).toBe(entry.path)
      expect(manifest?.entrypoints?.web, entry.slug).toBe(`runtime-${entry.slug}-driver.mjs`)
      expect(discovered?.sdkStatuses['model-drivers'], entry.slug).toBeUndefined()
    }

    expect(drivers.contributions()).toEqual([])
  })

  it('loads the four artifacts by URL and resolves every renderer entry beside the same plugin', async () => {
    const listed = driverEntries()
    const failed = await ensureRecords(platform, listed.map(entry => entry.address))
    expect(failed).toEqual([])

    for (const entry of listed) {
      expect(record(entry.address)?.state, entry.slug).toBe('loaded')
      expect(record(entry.address)?.sdkStatuses['model-drivers'], entry.slug).toBe(SdkStatus.HandedOff)
    }

    expect(drivers.contributions().map(contribution => contribution.driverId).sort())
      .toEqual(listed.map(entry => entry.address).sort())

    adapter = await host.openWindow('driver-discovery-window').then(opened => opened.adapter)

    for (const entry of listed) {
      const driverId = entry.address
      const key = entry.slug
      const started = await adapter.ensureEntry(driverId)
      expect(started.ok, started.ok ? '' : `${started.error.code}: ${started.error.message}`).toBe(true)

      for (const kind of [
        ModelDriverEntryKind.PROVIDER,
        ModelDriverEntryKind.MOUNT,
        ModelDriverEntryKind.PANELS,
        ModelDriverEntryKind.IMPORT,
        ModelDriverEntryKind.PICKER,
      ]) {
        const resolved = await adapter.resolveEntrypoint({ driverId, kind })
        expect(resolved.ok, `${driverId} ${kind}`).toBe(true)
        if (!resolved.ok)
          continue

        const driverUrl = new URL(`runtime-${key}-driver.mjs`, entry.path).href
        expect(resolved.value?.specifier, `${driverId} ${kind}`).toBe(kind === ModelDriverEntryKind.PICKER
          ? new URL(`runtime-${key}-driver-picker.mjs`, entry.path).href
          : driverUrl)
      }

      expect(customElements.get(`airi-${key}-runtime-mount`), driverId).toBeTruthy()
      expect(customElements.get(`airi-${key}-runtime-picker`), driverId).toBeTruthy()

      const picker = await adapter.pickerComponent(driverId)
      expect(picker.ok, picker.ok ? '' : `${picker.error.code}: ${picker.error.message}`).toBe(true)
      if (picker.ok)
        expect(picker.value, driverId).toBe(`airi-${key}-runtime-picker`)

      const mount = await adapter.mountComponent({
        driverId,
        surface: RendererMountSurfaceKind.STAGE,
        purpose: RendererMountPurpose.STAGE,
      })
      expect(mount.ok, mount.ok ? '' : `${mount.error.code}: ${mount.error.message}`).toBe(true)
      if (mount.ok)
        expect(mount.value, driverId).toBe(`airi-${key}-runtime-mount`)

      const importEntry = await adapter.importEntry(driverId)
      expect(importEntry.ok, importEntry.ok ? '' : `${importEntry.error.code}: ${importEntry.error.message}`).toBe(true)
      if (importEntry.ok)
        expect(importEntry.value, driverId).toBeTruthy()
    }
  })
})
