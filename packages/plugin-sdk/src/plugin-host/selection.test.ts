import type { PluginSource } from './core'
import type { PluginPackage } from './package'

import { describe, expect, it } from 'vitest'

import { bundledManifest } from './core'
import { createPlatform } from './platform'

function packageWith(loads: string[], id: string, over: { sdkKeys?: string[], fail?: boolean } = {}): PluginPackage {
  return {
    path: `memory/${id}`,
    manifest: bundledManifest({
      id,
      name: id.replaceAll('.', '-'),
      sdkKeys: over.sdkKeys ?? ['providers'],
    }),
    module: {
      kind: 'namespace',
      load: async () => {
        loads.push(id)
        if (over.fail) {
          throw new Error(`${id} failed`)
        }
        return { id }
      },
    },
  }
}

function source(id: string, packages: PluginPackage[]): PluginSource {
  return {
    id,
    category: 'user',
    discover: async () => packages,
  }
}

describe('manifest-keyed plugin selection', () => {
  it('selects enabled in-process records by SDK key, including records from a later source', async () => {
    const loads: string[] = []
    const platform = createPlatform({ store: null })
    platform.addSource(source('runtime', [
      packageWith(loads, 'custom.provider'),
      packageWith(loads, 'custom.unrelated', { sdkKeys: ['other-sdk'] }),
      packageWith(loads, 'custom.disabled'),
    ]))
    await platform.start()

    expect(platform.sdkAddresses('providers')).toEqual([])

    await platform.enable('custom.provider')
    expect(platform.sdkAddresses('providers')).toEqual(['custom.provider'])
    expect(await platform.ensureSdk('providers')).toEqual([])
    expect(loads).toEqual(['custom.provider'])

    // Arrival is not a boot-time inventory: another source discovered later joins
    // the same selection with no host-side address edit.
    platform.addSource(source('later', [packageWith(loads, 'later.provider')]))
    await platform.discover()
    await platform.enable('later.provider')

    expect(platform.sdkAddresses('providers')).toEqual(['custom.provider', 'later.provider'])
    expect(await platform.ensureSdk('providers')).toEqual([])
    expect(loads).toEqual(['custom.provider', 'later.provider'])

    // Already-loaded plus disabled records add no module executions.
    await platform.disable('custom.provider')
    expect(platform.sdkAddresses('providers')).toEqual(['later.provider'])
    expect(await platform.ensureSdk('providers')).toEqual([])
    expect(loads).toEqual(['custom.provider', 'later.provider'])
  })

  it('reports a failed record and continues with the remaining SDK records', async () => {
    const loads: string[] = []
    const platform = createPlatform({ store: null })
    platform.addSource(source('runtime', [
      packageWith(loads, 'broken.provider', { fail: true }),
      packageWith(loads, 'healthy.provider'),
    ]))
    await platform.start()
    await platform.enable('broken.provider')
    await platform.enable('healthy.provider')

    expect(await platform.ensureSdk('providers')).toEqual(['broken.provider'])
    expect(loads).toEqual(['broken.provider', 'healthy.provider'])
    expect(platform.view().find(record => record.address === 'broken.provider')?.state).toBe('faulted')
    expect(platform.view().find(record => record.address === 'healthy.provider')?.state).toBe('loaded')
  })

  it('loads enabled records only for SDK hooks this platform actually registered', async () => {
    const loads: string[] = []
    const platform = createPlatform({ store: null })
    platform.addSource(source('runtime', [
      packageWith(loads, 'custom.provider'),
      packageWith(loads, 'custom.driver', { sdkKeys: ['model-drivers'] }),
      packageWith(loads, 'custom.other', { sdkKeys: ['other-sdk'] }),
    ]))
    await platform.start()
    await platform.enable('custom.provider')
    await platform.enable('custom.driver')
    await platform.enable('custom.other')

    expect(await platform.ensureHookedPlugins()).toEqual([])
    expect(loads).toEqual([])

    await platform.registerSdkHook('providers', { onHandoffInProcess: () => {} })
    expect(await platform.ensureHookedPlugins()).toEqual([])
    expect(loads).toEqual(['custom.provider'])

    await platform.registerSdkHook('model-drivers', { onHandoffInProcess: () => {} })
    expect(await platform.ensureHookedPlugins()).toEqual([])
    expect(loads).toEqual(['custom.provider', 'custom.driver'])
  })
})
