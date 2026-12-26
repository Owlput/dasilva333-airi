import type { BundledPluginEntry, Logger } from '@proj-airi/plugin-sdk/plugin-host'
import type { CardAvatarCarrier } from '@proj-airi/stage-ui/libs/model-drivers/binding'

import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { describe, expect, it } from 'vitest'

import { planDriverBoot, startupDriverIdFromCards } from './model-drivers/startup-driver'
import { CATALOGUE_ADDRESSES, ENGINE_ADDRESS_ID, ensureRecords, RECORD_ADDRESSES, WEB_BUNDLED_RECORDS } from './plugin-bundled-records'

const silent: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

function fakeStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  }
}

// Stubs stand in for the provider packages: the table's load closures deep-import
// plugin sources (workers, wasm) that the plain-Node runner cannot evaluate; the
// load ORDER, addressing, and policy behavior around them are what this suite
// owns. The real specifiers ride typecheck and the desktop twin's suites.
function stubbedRecords(loadedOrder: string[]): BundledPluginEntry[] {
  return WEB_BUNDLED_RECORDS.map(record => ({
    ...record,
    load: async () => {
      loadedOrder.push(record.manifest.id!)
      return { default: {} }
    },
  }))
}

describe('web bundled records (the §6.2.3 flip, web twin of desktop P1)', () => {
  it('the table mirrors desktop: same three modules, id-addressed; catalogue plugins request storage', () => {
    expect(RECORD_ADDRESSES).toEqual([
      'ai.moeru.provider-local',
      'ai.moeru.provider-online',
      'ai.moeru.inference-engines',
    ])
    // The engine record hands off separately; the catalogue pull never ensures it.
    expect(CATALOGUE_ADDRESSES).toEqual(['ai.moeru.provider-local', 'ai.moeru.provider-online'])
    expect(ENGINE_ADDRESS_ID).toBe('ai.moeru.inference-engines')
    for (const { manifest } of WEB_BUNDLED_RECORDS) {
      expect(manifest.apiVersion).toBe('v1')
      expect(manifest.sdkKeys).toEqual(
        manifest.id === ENGINE_ADDRESS_ID
          ? ['providers']
          : ['providers', 'storage'],
      )
    }
  })

  it('bundled records discover enabled by category default and pull sequentially in precedence order', async () => {
    const loadedOrder: string[] = []
    const storage = fakeStorage()
    const platform = createPlatform({
      store: createStoragePolicyStore(storage, 'airi:plugins:v1'),
      log: silent,
    })
    platform.addSource(createBundledSource('bundled', stubbedRecords(loadedOrder)))

    await platform.discover()
    const states = Object.fromEntries(platform.view().map(record => [record.address, record.state]))
    expect(states).toMatchObject({
      'ai.moeru.provider-local': 'enabled',
      'ai.moeru.provider-online': 'enabled',
      'ai.moeru.inference-engines': 'enabled',
    })

    // §5.4: record order IS install precedence, and the pull is sequential.
    expect(await ensureRecords(platform, RECORD_ADDRESSES)).toEqual([])
    expect(loadedOrder).toEqual(RECORD_ADDRESSES)

    // Already-loaded answers without a second import (§8.2 cache).
    expect(await ensureRecords(platform, RECORD_ADDRESSES)).toEqual([])
    expect(loadedOrder.length).toBe(3)
  })

  it('a disabled bundled record actually gates the catalogue pull — the law the glob never enforced', async () => {
    const loadedOrder: string[] = []
    const storage = fakeStorage()
    const platform = createPlatform({
      store: createStoragePolicyStore(storage, 'airi:plugins:v1'),
      log: silent,
    })
    platform.addSource(createBundledSource('bundled', stubbedRecords(loadedOrder)))
    await platform.discover()
    await ensureRecords(platform, RECORD_ADDRESSES)

    await platform.disable('ai.moeru.provider-online')
    // Persisted (§7.1): the web lane is its own canonical store.
    expect(storage.map.size).toBeGreaterThan(0)
    expect(storage.getItem('airi:plugins:v1')).toContain('ai.moeru.provider-online')

    // ensureLoaded answers null for the disabled record (§5.4 "did not land"),
    // the other pulls proceed, and no new module bytes load.
    expect(await ensureRecords(platform, RECORD_ADDRESSES)).toEqual(['ai.moeru.provider-online'])
    expect(loadedOrder.length).toBe(3)
  })
})

describe('web driver boot selection', () => {
  const addresses = ['ai.moeru.driver.alpha', 'ai.moeru.driver.beta', 'ai.moeru.driver.gamma']

  it('awaits only the driver named by the active card and defers the rest in listing order', () => {
    expect(planDriverBoot(addresses, 'ai.moeru.driver.beta')).toEqual({
      startup: ['ai.moeru.driver.beta'],
      deferred: ['ai.moeru.driver.alpha', 'ai.moeru.driver.gamma'],
    })
  })

  it('defers every driver when the active card has no matching driver', () => {
    expect(planDriverBoot(addresses, undefined)).toEqual({ startup: [], deferred: addresses })
    expect(planDriverBoot(addresses, 'ai.moeru.driver.not-installed')).toEqual({ startup: [], deferred: addresses })
  })

  it('reads the driver id from the active card only', () => {
    const bound = (driverId: string): CardAvatarCarrier => ({
      extensions: { airi: { avatar: { driverId, modelId: 'model_a', profileId: 'profile_a' } } },
    })
    const cards: Array<[string, CardAvatarCarrier]> = [
      ['other', bound('ai.moeru.driver.alpha')],
      ['active', bound('ai.moeru.driver.beta')],
      ['unbound', {}],
    ]

    expect(startupDriverIdFromCards(cards, 'active')).toBe('ai.moeru.driver.beta')
    expect(startupDriverIdFromCards(cards, 'unbound')).toBeUndefined()
    expect(startupDriverIdFromCards(cards, 'missing')).toBeUndefined()
  })
})
