import type { ImageFileSourceRuntime } from './runtime'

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
})
