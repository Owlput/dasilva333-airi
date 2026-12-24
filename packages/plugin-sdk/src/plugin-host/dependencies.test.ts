import type { SdkHookContext } from './hooks'

import { describe, expect, it } from 'vitest'

import { bundledManifest, createBundledSource } from './core'
import { createPlatform } from './platform'
import { SdkStatus } from './registry'

const ID = 'com.example.dependency-injection'

function manifestWith(dependencies: string[]) {
  return bundledManifest({
    id: ID,
    name: 'dependency-injection',
    sdkKeys: ['dependency-injection'],
    dependencies,
  })
}

function addPlugin(platform: ReturnType<typeof createPlatform>, dependencies: string[], load = async () => ({})) {
  platform.addSource(createBundledSource('bundled', [{
    manifest: manifestWith(dependencies),
    load,
  }]))
}

describe('sdk dependency injection', () => {
  it('gives an in-process hook the host dependencies by identity', async () => {
    const vue = { ref: () => 'vue' }
    const i18n = { locale: 'en' }
    const values = {
      vue,
      'vue-i18n': i18n,
      'unused': { value: 'not declared' },
    }
    const contexts: SdkHookContext[] = []
    const platform = createPlatform({ dependencies: values })
    await platform.registerSdkHook('dependency-injection', {
      onHandoffInProcess: (_namespace, _info, context) => {
        contexts.push(context)
      },
    })
    addPlugin(platform, ['vue', 'vue-i18n'])
    await platform.start()
    await platform.overrideLoad(ID)

    const context = contexts[0]!
    expect(context.dependencies.require('vue')).toBe(vue)
    expect(context.dependencies.get('vue-i18n')).toBe(i18n)
    expect(context.dependencies.has('missing')).toBe(false)
    expect(context.dependencies.has('unused')).toBe(false)
    expect(context.dependencies.get('missing')).toBeUndefined()
    expect(() => context.dependencies.require('missing')).toThrow('Plugin dependency "missing" was not provided')
    expect(Object.isFrozen(context)).toBe(true)
    expect(Object.isFrozen(context.dependencies)).toBe(true)

    // The container freezes the host's mapping, not the live values it names.
    values.vue = { ref: () => 'other' }
    expect(context.dependencies.require('vue')).toBe(vue)
  })

  it('passes the same host dependencies to disable', async () => {
    const host = { marker: Symbol('host') }
    let bound: unknown
    let disabled: unknown
    const platform = createPlatform({ dependencies: { host } })
    await platform.registerSdkHook('dependency-injection', {
      onHandoffInProcess: (namespace, _info, context) => {
        (namespace as { bindHost: (value: unknown) => void }).bindHost(context.dependencies.require('host'))
      },
      onDisable: (_info, context) => {
        disabled = context.dependencies.require('host')
      },
    })
    addPlugin(platform, ['host'], async () => ({
      bindHost: (value: unknown) => {
        bound = value
      },
    }))
    await platform.start()
    await platform.enable(ID)
    await platform.load(ID)
    expect(bound).toBe(host)
    await platform.disable(ID)
    expect(disabled).toBe(host)
  })

  it('records a missing dependency as a failed SDK hand-off, not a host crash', async () => {
    const platform = createPlatform()
    await platform.registerSdkHook('dependency-injection', {
      onHandoffInProcess: (_namespace, _info, context) => {
        context.dependencies.require('not-provided')
      },
    })
    addPlugin(platform, ['not-provided'])
    await platform.start()
    await platform.overrideLoad(ID)

    const record = platform.view().find(entry => entry.address === ID)
    expect(record?.sdkStatuses['dependency-injection']).toBe(SdkStatus.Failed)
  })
})
