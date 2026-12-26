import type { CardAvatarCarrier } from '@proj-airi/stage-ui/libs/model-drivers/binding'

import { planDriverBoot, startupDriverIdFromCards } from '@proj-airi/stage-ui/libs/model-drivers/startup-driver'
import { describe, expect, it } from 'vitest'

import { ensureRecords } from './plugin-bundled-records'

describe('ensureRecords', () => {
  it('continues after one load fails and reports only the records that did not land', async () => {
    const seen: string[] = []
    const platform = {
      ensureLoaded: async (address: string) => {
        seen.push(address)
        if (address === 'broken')
          throw new Error('load failed')
        if (address === 'disabled')
          return null
        return { address, namespace: {} }
      },
    }

    expect(await ensureRecords(platform, ['ready', 'disabled', 'broken', 'last'])).toEqual(['disabled', 'broken'])
    expect(seen).toEqual(['ready', 'disabled', 'broken', 'last'])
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
