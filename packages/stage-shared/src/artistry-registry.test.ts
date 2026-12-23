import type { ArtistryDriverModule } from './artistry-registry'

import { describe, expect, it } from 'vitest'

import { artistryDriverId, artistryDrivers } from './artistry-registry'

describe('artistryDriverId', () => {
  it('answers the file name without its extension', () => {
    expect(artistryDriverId('../../../plugins/provider-online/src/artistry/example-vendor.ts')).toBe('example-vendor')
    expect(artistryDriverId('./artistry/another.mts')).toBe('another')
  })
})

describe('artistryDrivers', () => {
  it('skips modules that carry no declaration', () => {
    const drivers = artistryDrivers({
      './artistry/helpers.ts': { default: undefined },
      './artistry/vendor.ts': {
        default: {
          name: 'Vendor',
          job: {
            kind: 'direct',
            submit: () => ({ url: 'https://example.test' }),
          },
        },
      },
    })

    expect([
      ...drivers.keys(),
    ]).toEqual(['vendor'])
  })

  it('skips a module whose default export is not a driver', () => {
    const drivers = artistryDrivers({
      './artistry/not-a-driver.ts': {
        default: { name: 'x' } as ArtistryDriverModule['default'],
      },
    })

    expect(drivers.size).toBe(0)
  })

  it('keeps the first declaration when two modules claim one id', () => {
    const first = {
      name: 'First',
      job: {
        kind: 'direct' as const,
        submit: () => ({ url: 'https://example.test/1' }),
      },
    }
    const second = {
      name: 'Second',
      job: {
        kind: 'direct' as const,
        submit: () => ({ url: 'https://example.test/2' }),
      },
    }

    const drivers = artistryDrivers({
      './a/vendor.ts': { default: first },
      './b/vendor.ts': { default: second },
    })

    expect(drivers.get('vendor')?.name).toBe('First')
  })
})
