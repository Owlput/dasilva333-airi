import { describe, expect, it } from 'vitest'

import { filterRemoteHostsWithProviders } from './remote-multimodal'

// ROOT CAUSE:
//
// Every tab exposes multimodal, but only a MediaPipe host advertises a pose
// provider. Listing all remote tabs selected the main app tab first and Start
// threw "No pose provider ...". Hosts must now advertise a provider.
describe('remote multimodal host filtering', () => {
  it('excludes remote multimodal tabs that advertise no pose provider', () => {
    expect(filterRemoteHostsWithProviders(
      ['web-main', 'web-host'],
      [{ placement: 'remote', instanceId: 'web-host' }],
    )).toEqual(['web-host'])
  })

  it('ignores local provider listings and keeps the discovered host order', () => {
    expect(filterRemoteHostsWithProviders(
      ['web-b', 'web-local', 'web-a'],
      [
        { placement: 'local', instanceId: 'web-local' },
        { placement: 'remote', instanceId: 'web-a' },
        { placement: 'remote', instanceId: 'web-b' },
      ],
    )).toEqual(['web-b', 'web-a'])
  })

  it('ignores a provider host that the multimodal enumeration did not return', () => {
    expect(filterRemoteHostsWithProviders(
      ['web-host'],
      [{ placement: 'remote', instanceId: 'web-disappeared' }],
    )).toEqual([])
  })
})
