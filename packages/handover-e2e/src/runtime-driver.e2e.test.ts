import type { PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

describe('manifest-driven runtime builder', () => {
  it('discovers, emits, and loads an arbitrary plugin package from its own manifest and entry', async () => {
    const fixtureDir = mkdtempSync(fileURLToPath(new URL('../.runtime-builder-acceptance-', import.meta.url)))
    try {
      const name = 'acceptance-plugin'
      writeFileSync(join(fixtureDir, 'airi_plugin_manifest.json'), JSON.stringify({
        apiVersion: 'v1',
        kind: 'manifest.plugin.airi.moeru.ai',
        id: `ai.moeru.${name}`,
        name,
        version: '1.0.0',
        sdkKeys: ['acceptance'],
        entrypoints: { web: 'entry.ts' },
      }))
      writeFileSync(join(fixtureDir, 'entry.ts'), `export default { id: '${name}', value: 42 }\n`)

      const outDir = join(fixtureDir, 'out')
      execFileSync(process.execPath, [
        fileURLToPath(new URL('../scripts/build-runtime-plugins.mjs', import.meta.url)),
        '--root',
        fixtureDir,
        '--out-dir',
        outDir,
        '--targets',
        'web',
      ], { stdio: 'pipe' })

      const listing = JSON.parse(readFileSync(join(outDir, 'index.json'), 'utf-8')) as {
        plugins: Array<{ slug: string, manifest: { entrypoints: Record<string, string> } }>
      }
      expect(listing.plugins.map(entry => entry.slug)).toEqual([name])
      expect(listing.plugins[0]?.manifest.entrypoints).toEqual({ web: 'web.mjs' })
      expect(existsSync(join(outDir, name, 'web.mjs'))).toBe(true)

      const builtManifest = JSON.parse(readFileSync(join(outDir, name, 'airi_plugin_manifest.json'), 'utf-8'))
      const seen: unknown[] = []
      const platform = createPlatform({ store: null })
      await platform.registerSdkHook('acceptance', {
        onHandoffInProcess: (namespace) => {
          seen.push(namespace)
        },
      })
      platform.addSource({
        id: 'acceptance-fixture',
        category: 'user',
        async discover() {
          return [{
            path: pathToFileURL(join(outDir, name, 'airi_plugin_manifest.json')).href,
            manifest: builtManifest,
            module: {
              kind: 'namespace',
              load: async () => await import(pathToFileURL(join(outDir, name, 'web.mjs')).href),
            },
          }]
        },
      })

      await platform.start()
      await platform.enable(`ai.moeru.${name}`)
      await platform.load(`ai.moeru.${name}`)

      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({ default: { id: name, value: 42 } })
    }
    finally {
      rmSync(fixtureDir, { recursive: true, force: true })
    }
  })
})
