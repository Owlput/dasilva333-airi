import type { PluginPackage, PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import type { ImageFileSourceRuntime } from './runtime'

import { bundledManifest } from '@proj-airi/plugin-sdk/plugin-host'
import { describe, expect, it } from 'vitest'

import { defineMultimodalRuntimePlugin } from './plugin'
import { startMultimodalRuntimeHost } from './plugin-host'
import { getImageFileSourceRuntime, registerImageFileSourceRuntime } from './runtime'

const ADDRESS = 'ai.moeru.test-multimodal-runtime'

function fakeImageRuntime(): ImageFileSourceRuntime {
  return {
    probeImageFile: async () => ({ width: 1, height: 1 }),
    addImageFileSource: async () => {
      throw new Error('unexpected image source registration')
    },
  }
}

describe('multimodal runtime plugin host', () => {
  it('loads a bundled record through the plugin SDK and disposes it on disable', async () => {
    const runtime = fakeImageRuntime()
    const plugin = defineMultimodalRuntimePlugin({
      id: 'test.multimodal',
      install: () => registerImageFileSourceRuntime(runtime),
    })

    const platform = await startMultimodalRuntimeHost({
      entries: [
        {
          id: ADDRESS,
          name: 'test-multimodal-runtime',
          load: async () => ({ default: plugin }),
        },
      ],
    })

    try {
      expect(getImageFileSourceRuntime()).toBe(runtime)
      expect(platform.view().find(record => record.address === ADDRESS)?.sdkStatuses.multimodal)
        .toBe('handed-off')

      await platform.disable(ADDRESS)
      expect(() => getImageFileSourceRuntime()).toThrow('Image file source runtime is not registered')
    }
    finally {
      await platform.disable(ADDRESS).catch(() => {})
    }
  })

  it('fails clearly when a record cannot complete the multimodal hand-off', async () => {
    await expect(startMultimodalRuntimeHost({
      entries: [
        {
          id: ADDRESS,
          name: 'invalid-multimodal-runtime',
          load: async () => ({
            default: {
              apiVersion: 999,
              id: 'invalid',
              install: () => () => {},
            },
          }),
        },
      ],
    })).rejects.toThrow('Multimodal runtime plugins did not load')

    expect(() => getImageFileSourceRuntime()).toThrow('Image file source runtime is not registered')
  })

  it('discovers multimodal records from a plugin-SDK source and ignores unrelated SDK keys', async () => {
    const runtime = fakeImageRuntime()
    let unrelatedLoads = 0
    const plugin = defineMultimodalRuntimePlugin({
      id: 'test.multimodal-from-source',
      install: () => registerImageFileSourceRuntime(runtime),
    })
    const source: PluginSource = {
      id: 'test-multimodal-source',
      category: 'bundled',
      discover: async (): Promise<PluginPackage[]> => [
        {
          path: 'memory/multimodal',
          manifest: bundledManifest({
            id: ADDRESS,
            name: 'test-multimodal-runtime',
            sdkKeys: ['multimodal'],
          }),
          module: { kind: 'namespace', load: async () => ({ default: plugin }) },
        },
        {
          path: 'memory/unrelated',
          manifest: bundledManifest({
            id: 'ai.moeru.test-unrelated',
            name: 'test-unrelated',
            sdkKeys: ['other-sdk'],
          }),
          module: {
            kind: 'namespace',
            load: async () => {
              unrelatedLoads += 1
              return {}
            },
          },
        },
      ],
    }

    const platform = await startMultimodalRuntimeHost({ sources: [source] })
    try {
      expect(getImageFileSourceRuntime()).toBe(runtime)
      expect(unrelatedLoads).toBe(0)
      expect(platform.sdkAddresses('multimodal')).toEqual([ADDRESS])
    }
    finally {
      await platform.disable(ADDRESS).catch(() => {})
    }
  })

  it('selects only the manifest entry declared for the requested target', async () => {
    const runtime = fakeImageRuntime()
    let otherTargetLoads = 0
    const plugin = defineMultimodalRuntimePlugin({
      id: 'test.multimodal-target',
      install: () => registerImageFileSourceRuntime(runtime),
    })
    const source: PluginSource = {
      id: 'targeted-multimodal-source',
      category: 'bundled',
      discover: async (): Promise<PluginPackage[]> => [
        {
          path: 'memory/web',
          manifest: {
            ...bundledManifest({ id: ADDRESS, name: 'test-multimodal-target', sdkKeys: ['multimodal'] }),
            entrypoints: { web: 'web.mjs' },
          },
          module: { kind: 'namespace', load: async () => ({ default: plugin }) },
        },
        {
          path: 'memory/renderer',
          manifest: {
            ...bundledManifest({ id: 'ai.moeru.test-other-target', name: 'test-other-target', sdkKeys: ['multimodal'] }),
            entrypoints: { 'electron-renderer': 'renderer.mjs' },
          },
          module: {
            kind: 'namespace',
            load: async () => {
              otherTargetLoads += 1
              return { default: plugin }
            },
          },
        },
      ],
    }

    const platform = await startMultimodalRuntimeHost({ sources: [source], target: 'web' })
    try {
      expect(getImageFileSourceRuntime()).toBe(runtime)
      expect(otherTargetLoads).toBe(0)
      expect(platform.view().find(record => record.address === ADDRESS)?.sdkStatuses.multimodal).toBe('handed-off')
    }
    finally {
      await platform.disable(ADDRESS).catch(() => {})
    }
  })
})
