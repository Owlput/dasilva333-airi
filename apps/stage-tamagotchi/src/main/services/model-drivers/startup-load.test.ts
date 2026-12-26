import { describe, expect, it } from 'vitest'

import { createModelDriverStartupLoader } from './startup-load'

describe('createModelDriverStartupLoader', () => {
  it('awaits the active card driver before starting the deferred driver pass', async () => {
    const events: string[] = []
    let releaseActive!: () => void
    const active = new Promise<void>((resolve) => {
      releaseActive = resolve
    })
    const platform = {
      sdkAddresses: (key: string) => {
        events.push(`addresses:${key}`)
        return ['active', 'other']
      },
      ensureLoaded: async (address: string) => {
        events.push(`load:${address}`)
        await active
        return { namespace: true }
      },
      ensureSdk: async (key: string) => {
        events.push(`deferred:${key}`)
        return []
      },
    }
    const prepare = createModelDriverStartupLoader(platform)

    const first = prepare('active')
    await Promise.resolve()
    expect(events).toEqual(['addresses:model-drivers', 'load:active'])

    releaseActive()
    await first
    expect(events).toEqual([
      'addresses:model-drivers',
      'load:active',
      'deferred:model-drivers',
    ])

    expect(prepare('active')).toBe(first)
    await prepare('other')
    expect(events.filter(event => event === 'deferred:model-drivers')).toHaveLength(1)
  })

  it('defers a driver binding that is not a currently allowed driver record', async () => {
    const events: string[] = []
    const platform = {
      sdkAddresses: () => ['allowed'],
      ensureLoaded: async (address: string) => {
        events.push(`load:${address}`)
        return null
      },
      ensureSdk: async () => {
        events.push('deferred')
        return []
      },
    }
    const prepare = createModelDriverStartupLoader(platform)

    await prepare('not-allowed-or-stale')

    expect(events).toEqual(['deferred'])
  })
})
