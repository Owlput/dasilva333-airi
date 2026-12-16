/**
 * The panels entry.
 *
 * Only the declarations are asserted: resolving a component means importing a `.vue` file, which is the host's
 * job (`DriverPanelHost`) and needs an SFC build this Node suite does not have. What can be checked here is the
 * part the adapter validates — unique ids, labels an i18n lookup can try, a lazy factory per panel — plus the
 * fact that the driver declares the six panels it advertises through `capabilities.panels`.
 */
import { describe, expect, it } from 'vitest'

import { declarations } from './panels'

describe('vrm panels', () => {
  it('declares appearance, motion, render, prompt, capabilities and studio, in that order', () => {
    expect(declarations().map(panel => panel.id)).toEqual([
      'vrm-appearance',
      'vrm-motion',
      'vrm-render',
      'vrm-prompt',
      'vrm-capabilities',
      'vrm-studio',
    ])
  })

  it('labels every panel with a key under the driver namespace', () => {
    for (const panel of declarations()) {
      expect(panel.label.startsWith('model-drivers.vrm.')).toBe(true)
      expect(typeof panel.component).toBe('function')
    }
  })

  it('gives every panel a unique id', () => {
    const ids = declarations().map(panel => panel.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('does not restrict its panels to a surface', () => {
    // A profile is editable with no stage in the window, so a `surfaces` filter would hide the only UI that can
    // edit it. The host decides where a panel is offered; the driver does not narrow it without a reason.
    for (const panel of declarations()) {
      expect(panel.surfaces).toBeUndefined()
      expect(panel.hostSurfaces).toBeUndefined()
    }
  })

  it('answers a fresh list each call, so a host cannot mutate the driver\'s declaration', () => {
    const first = declarations()
    first.push({
      id: 'injected',
      label: 'Injected',
      component: async () => ({ default: {} as never }),
    })

    expect(declarations()).toHaveLength(6)
  })
})
