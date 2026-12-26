import type { DisableInfo, HandoffInfo, SdkHookContext } from './hooks'

import { PLUGIN_API_VERSION, PLUGIN_MANIFEST_KIND } from '@proj-airi/plugin-protocol/types'
import { describe, expect, it } from 'vitest'

import { createPluginDependencyContainer } from './hooks'
import { createI18nSdkHook, I18N_SDK_KEY, pluginLocalesOf } from './i18n'
import { createPlatform } from './platform'
import { SdkStatus } from './registry'

const context: SdkHookContext = { dependencies: createPluginDependencyContainer() }

function infoFor(address: string): HandoffInfo {
  return {
    address,
    id: address,
    name: address.split('.').at(-1) ?? address,
    category: 'in-process',
    manifest: {
      apiVersion: PLUGIN_API_VERSION,
      kind: PLUGIN_MANIFEST_KIND,
      id: address,
      name: 'localized',
      version: '1.0.0',
      sdkKeys: [I18N_SDK_KEY],
      entrypoints: { default: 'entry.mjs' },
    },
    sdkKey: I18N_SDK_KEY,
    reason: null,
  }
}

function disableInfoFor(info: HandoffInfo): DisableInfo {
  return {
    address: info.address,
    id: info.id,
    name: info.name,
    category: info.category,
    manifest: info.manifest,
    reason: 'disabled',
  }
}

describe('generic plugin SDK i18n contributions', () => {
  it('collects the locales export from a plugin namespace and notifies once', async () => {
    const changes: number[] = []
    const handle = createI18nSdkHook({ onChange: () => changes.push(Date.now()) })
    const address = 'com.example.localized'
    const locales = { en: { hello: 'Hello' } }

    await handle.hook.onHandoffInProcess?.({ locales }, infoFor(address), context)

    expect(handle.localeContributions()).toEqual([{ address, locales }])
    expect(handle.localeBundles()).toEqual([locales])
    expect(changes).toHaveLength(1)
  })

  it('replaces a plugin bundle without duplicating it and withdraws only the disabled plugin', async () => {
    const handle = createI18nSdkHook()
    const first = infoFor('com.example.first')
    const second = infoFor('com.example.second')
    const firstLocales = { en: { first: 'First' } }
    const secondLocales = { en: { second: 'Second' } }

    await handle.hook.onHandoffInProcess?.({ locales: firstLocales }, first, context)
    await handle.hook.onHandoffInProcess?.({ locales: secondLocales }, second, context)
    expect(handle.localeContributions()).toEqual([
      { address: first.address, locales: firstLocales },
      { address: second.address, locales: secondLocales },
    ])

    const replacement = { en: { first: 'Replaced' } }
    await handle.hook.onHandoffInProcess?.({ locales: replacement }, first, context)
    expect(handle.localeContributions()).toEqual([
      { address: first.address, locales: replacement },
      { address: second.address, locales: secondLocales },
    ])

    await handle.hook.onDisable?.(disableInfoFor(first), context)
    expect(handle.localeContributions()).toEqual([
      { address: second.address, locales: secondLocales },
    ])
  })

  it('ignores a namespace without locales and clears the contribution when a reload omits them', async () => {
    const changes: number[] = []
    const handle = createI18nSdkHook({ onChange: () => changes.push(Date.now()) })
    const info = infoFor('com.example.missing')

    await handle.hook.onHandoffInProcess?.({}, info, context)
    expect(handle.localeContributions()).toEqual([])
    expect(changes).toHaveLength(0)

    await handle.hook.onHandoffInProcess?.({ locales: { en: { title: 'Title' } } }, info, context)
    await handle.hook.onHandoffInProcess?.({}, info, context)
    expect(handle.localeContributions()).toEqual([])
    expect(changes).toHaveLength(2)

    await handle.hook.onDisable?.(disableInfoFor(info), context)
    expect(changes).toHaveLength(2)
  })

  it('reads named and default-exported locale bundles but rejects non-object values', () => {
    const locales = { en: { title: 'Title' } }
    expect(pluginLocalesOf({ locales })).toBe(locales)
    expect(pluginLocalesOf({ default: { locales } })).toBe(locales)
    expect(pluginLocalesOf({ locales: [] })).toBeUndefined()
    expect(pluginLocalesOf({ locales: null })).toBeUndefined()
    expect(pluginLocalesOf(null)).toBeUndefined()
  })

  it('receives a plugin declaring the i18n key through the real platform handoff and clears it on disable', async () => {
    const address = 'com.example.platform-localized'
    const info = infoFor(address)
    const locales = { en: { title: 'Platform Title' } }
    const platform = createPlatform({ store: null })
    const handle = createI18nSdkHook()
    await platform.registerSdkHook(I18N_SDK_KEY, handle.hook)
    platform.addSource({
      id: 'i18n-contribution-test',
      category: 'user',
      async discover() {
        return [{
          path: 'mem://platform-localized',
          manifest: info.manifest,
          module: {
            kind: 'namespace',
            load: async () => ({ locales }),
          },
        }]
      },
    })

    await platform.start()
    await platform.enable(address)
    await platform.load(address)

    expect(handle.localeContributions()).toEqual([{ address, locales }])
    expect(platform.view().find(entry => entry.address === address)?.sdkStatuses[I18N_SDK_KEY])
      .toBe(SdkStatus.HandedOff)

    await platform.disable(address)
    expect(handle.localeContributions()).toEqual([])
  })
})
