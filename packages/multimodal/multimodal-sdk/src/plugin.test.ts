import type { ImageFileSourceRuntime } from './runtime'

import { describe, expect, it, vi } from 'vitest'

import { createMultimodalRuntimeSdkHook, defineMultimodalRuntimePlugin, MULTIMODAL_RUNTIME_PLUGIN_API } from './plugin'
import { getImageFileSourceRuntime } from './runtime'

function fakeImageRuntime(): ImageFileSourceRuntime {
  return {
    probeImageFile: vi.fn(async () => ({ width: 1, height: 1 })),
    addImageFileSource: vi.fn(async () => {
      throw new Error('unexpected image source registration')
    }),
  }
}

describe('multimodal runtime SDK hook', () => {
  it('installs a default-exported plugin and withdraws its runtime on disable', () => {
    const hook = createMultimodalRuntimeSdkHook()
    const runtime = fakeImageRuntime()
    const plugin = defineMultimodalRuntimePlugin({
      id: 'test.image',
      install: registrar => registrar.registerImageFileSourceRuntime(runtime),
    })

    hook.onHandoffInProcess({ default: plugin }, { address: 'test.image' })
    expect(getImageFileSourceRuntime()).toBe(runtime)

    hook.onDisable({ address: 'test.image' })
    expect(() => getImageFileSourceRuntime()).toThrow('Image file source runtime is not registered')
  })

  it('withdraws the previous contribution before replacing a hand-off', () => {
    const hook = createMultimodalRuntimeSdkHook()
    const first = fakeImageRuntime()
    const second = fakeImageRuntime()
    const firstWithdrawal = vi.fn()
    const firstPlugin = defineMultimodalRuntimePlugin({
      id: 'test.image-first',
      install: (registrar) => {
        const withdraw = registrar.registerImageFileSourceRuntime(first)
        return () => {
          withdraw()
          firstWithdrawal()
        }
      },
    })
    const secondPlugin = defineMultimodalRuntimePlugin({
      id: 'test.image-second',
      install: registrar => registrar.registerImageFileSourceRuntime(second),
    })

    hook.onHandoffInProcess({ default: firstPlugin }, { address: 'test.image' })
    hook.onHandoffInProcess({ default: secondPlugin }, { address: 'test.image' })

    expect(firstWithdrawal).toHaveBeenCalledOnce()
    expect(getImageFileSourceRuntime()).toBe(second)
    hook.onDisable({ address: 'test.image' })
    expect(() => getImageFileSourceRuntime()).toThrow('Image file source runtime is not registered')
  })

  it('rejects a module without a compatible runtime plugin', () => {
    const hook = createMultimodalRuntimeSdkHook()

    expect(() => hook.onHandoffInProcess({}, { address: 'test.missing' }))
      .toThrow('hands off no MultimodalRuntimePlugin')
    expect(() => hook.onHandoffInProcess({
      default: {
        apiVersion: MULTIMODAL_RUNTIME_PLUGIN_API + 1,
        id: 'test.future',
        install: () => () => {},
      },
    }, { address: 'test.future' })).toThrow('was authored against multimodal runtime plugin api')
    expect(() => hook.onHandoffInProcess({
      default: {
        apiVersion: MULTIMODAL_RUNTIME_PLUGIN_API - 1,
        id: 'test.old',
        install: () => () => {},
      },
    }, { address: 'test.old' })).toThrow('was authored against multimodal runtime plugin api')
  })

  it('accepts the named contribution used by a multi-SDK plugin', () => {
    const hook = createMultimodalRuntimeSdkHook()
    const runtime = fakeImageRuntime()
    const plugin = defineMultimodalRuntimePlugin({
      id: 'test.named',
      install: registrar => registrar.registerImageFileSourceRuntime(runtime),
    })

    hook.onHandoffInProcess({ multimodalPlugin: plugin }, { address: 'test.named' })

    expect(getImageFileSourceRuntime()).toBe(runtime)
    hook.onDisable({ address: 'test.named' })
  })
})
