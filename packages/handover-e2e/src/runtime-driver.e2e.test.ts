import type { PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import { bundledManifest, createPlatform, RegistryState } from '@proj-airi/plugin-sdk/plugin-host'
import { driverKitManifest } from '@proj-airi/stage-renderer-sdk/driver-conformance'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'

const DRIVER_ID = 'ai.moeru.airi.runtime-driver-fixture'
const PLUGIN_ADDRESS = DRIVER_ID

function moduleUrl(source: string): string {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`
}

const globalProbe = globalThis as typeof globalThis & { __runtimeDriverProviderStarts?: number }

afterEach(() => {
  delete globalProbe.__runtimeDriverProviderStarts
})

describe('runtime model-driver plugin loading', () => {
  it('discovers a served plugin, registers its driver after load, and launches its URL provider entry', async () => {
    const providerUrl = moduleUrl([
      'export const startProviderEntry = async options => {',
      '  globalThis.__runtimeDriverProviderStarts = (globalThis.__runtimeDriverProviderStarts ?? 0) + 1',
      '  await options.services.storage.set("runtime-plugin-state", { source: "runtime-provider" })',
      '  options.services.sharedValue.set("runtime-plugin-state", { source: "runtime-provider" })',
      '  return { onMessage() {} }',
      '}',
    ].join('\n'))
    const driverManifest = driverKitManifest({ id: DRIVER_ID })
    const driverEntry = [
      `const manifest = ${JSON.stringify(driverManifest)}`,
      'export { manifest }',
      'export const createManager = async () => ({',
      '  deliver: async () => ({ ok: false, error: { code: "internal", message: "fixture does not deliver" } }),',
      '  listModels: async () => ({ ok: true, value: [] }),',
      '  resolveEntrypoint: async request => request.kind === "provider" ? { ok: true, value: { specifier: "./provider.mjs" } } : { ok: true, value: null },',
      '  onModelsChanged: () => () => {},',
      '})',
    ].join('\n')
    const pluginManifest = bundledManifest({
      id: DRIVER_ID,
      name: 'runtime-driver-fixture',
      sdkKeys: ['model-drivers'],
      entrypoints: { node: 'entry.mjs', web: 'entry.mjs' },
    })
    const source: PluginSource = {
      id: 'runtime-driver-served',
      category: 'user',
      async discover() {
        return [{
          path: 'https://plugins.example/airi_plugin_manifest.json',
          manifest: pluginManifest,
          module: {
            kind: 'namespace',
            load: async () => await import(/* @vite-ignore */ moduleUrl(driverEntry)),
          },
        }]
      },
    }
    const platform = createPlatform({ store: null })
    const drivers = createDriversSdkHook({
      info: () => {},
      warn: () => {},
    }, {
      resolveEntrypointSpecifier: ({ specifier }) => specifier === './provider.mjs' ? providerUrl : undefined,
    })
    await platform.registerSdkHook('model-drivers', drivers.hook)
    platform.addSource(source)

    await platform.start()
    // The mounted host runs the real one-shot registry before the runtime record
    // is enabled. The stub driver is already there; the plugin's arrival is late.
    const host = await createInProcessHost()
    drivers.bind(host.service.registry)

    try {
      expect(platform.view().find(record => record.address === PLUGIN_ADDRESS)?.state).toBe(RegistryState.Disabled)
      await platform.enable(PLUGIN_ADDRESS)
      await platform.ensureLoaded(PLUGIN_ADDRESS)

      expect(host.service.registry.isKnown(DRIVER_ID)).toBe(true)
      expect(host.service.registry.isEnabled(DRIVER_ID)).toBe(true)
      expect(host.service.registry.get(DRIVER_ID)).toBeDefined()

      await host.openWindow('runtime-window')
      const opened = await host.service.registry.requestRenderer({ driverId: DRIVER_ID })

      expect(opened).toMatchObject({ ok: true })
      expect(globalProbe.__runtimeDriverProviderStarts).toBe(1)
      const services = host.window('runtime-window')!.adapter.servicesFor(DRIVER_ID)
      expect(await services?.storage.get('runtime-plugin-state')).toEqual({ source: 'runtime-provider' })
      expect(services?.sharedValue.get('runtime-plugin-state')).toEqual({ source: 'runtime-provider' })
    }
    finally {
      await host.close()
    }
  })
})
