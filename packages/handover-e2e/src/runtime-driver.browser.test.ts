import type { PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import { bundledManifest, createPlatform, RegistryState } from '@proj-airi/plugin-sdk/plugin-host'
import { createServedSource } from '@proj-airi/plugin-sdk/plugin-host/web'
import { RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost, STUB_MANIFEST } from '@proj-airi/stage-renderer-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'

const DRIVER_ID = 'ai.moeru.airi.runtime-driver-browser-fixture'
const PLUGIN_ADDRESS = DRIVER_ID

const blobs: string[] = []
const globalProbe = globalThis as typeof globalThis & { __runtimeBrowserDriverStarts?: number }

function moduleBlob(source: string): string {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  blobs.push(url)
  return url
}

afterEach(() => {
  for (const url of blobs.splice(0))
    URL.revokeObjectURL(url)
  delete globalProbe.__runtimeBrowserDriverStarts
})

describe('runtime model-driver plugin loading in Chromium', () => {
  it('loads a plugin-relative runtime provider through a blob module URL', async () => {
    const providerUrl = moduleBlob([
      'export const startProviderEntry = () => {',
      '  globalThis.__runtimeBrowserDriverStarts = (globalThis.__runtimeBrowserDriverStarts ?? 0) + 1',
      '  return { onMessage() {} }',
      '}',
    ].join('\n'))
    const mountUrl = moduleBlob('export default "airi-runtime-driver-mount"')
    const driverManifest = {
      ...STUB_MANIFEST,
      id: DRIVER_ID,
      name: 'Runtime browser driver fixture',
      entry: { manager: `${DRIVER_ID}/manager` },
    }
    const driverEntryUrl = moduleBlob([
      `const manifest = ${JSON.stringify(driverManifest)}`,
      'export { manifest }',
      'export const createManager = async () => ({',
      '  deliver: async () => ({ ok: false, error: { code: "internal", message: "fixture does not deliver" } }),',
      '  listModels: async () => ({ ok: true, value: [] }),',
      '  resolveEntrypoint: async request => request.kind === "provider" ? { ok: true, value: { specifier: "./provider.mjs" } } : request.kind === "mount" ? { ok: true, value: { specifier: "./mount.mjs" } } : { ok: true, value: null },',
      '  onModelsChanged: () => () => {},',
      '})',
    ].join('\n'))
    const source: PluginSource = createServedSource({
      id: 'runtime-driver-browser-served',
      category: 'user',
      async list() {
        return [{
          path: driverEntryUrl,
          manifest: bundledManifest({
            id: DRIVER_ID,
            name: 'runtime-driver-browser-fixture',
            sdkKeys: ['model-drivers'],
            entrypoints: { web: 'entry.mjs', node: 'entry.mjs' },
          }),
        }]
      },
      async importEntry(_manifest, { path }) {
        return await import(/* @vite-ignore */ path)
      },
    })
    const platform = createPlatform({ store: null })
    const drivers = createDriversSdkHook({
      info: () => {},
      warn: () => {},
    }, {
      resolveEntrypointSpecifier: ({ specifier }) => specifier === './provider.mjs'
        ? providerUrl
        : specifier === './mount.mjs' ? mountUrl : undefined,
    })
    await platform.registerSdkHook('model-drivers', drivers.hook)
    platform.addSource(source)

    await platform.start()
    const host = await createInProcessHost()
    drivers.bind(host.service.registry)

    try {
      expect(platform.view().find(record => record.address === PLUGIN_ADDRESS)?.state).toBe(RegistryState.Disabled)
      await platform.enable(PLUGIN_ADDRESS)
      await platform.ensureLoaded(PLUGIN_ADDRESS)

      expect(host.service.registry.isKnown(DRIVER_ID)).toBe(true)
      await host.openWindow('runtime-browser-window')
      const opened = await host.service.registry.requestRenderer({ driverId: DRIVER_ID })

      expect(opened).toMatchObject({ ok: true })
      expect(globalProbe.__runtimeBrowserDriverStarts).toBe(1)

      const mounted = await host.window('runtime-browser-window')!.adapter.mountComponent({
        driverId: DRIVER_ID,
        surface: RendererMountSurfaceKind.ACTING,
        purpose: RendererMountPurpose.ACTING,
      })
      expect(mounted).toMatchObject({ ok: true, value: 'airi-runtime-driver-mount' })
    }
    finally {
      await host.close()
    }
  })
})
