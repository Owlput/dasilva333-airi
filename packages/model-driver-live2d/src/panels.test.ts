/**
 * The panels entry.
 *
 * Only the declarations are asserted: resolving a component means importing a `.vue` file, which is the host's job
 * (`DriverPanelHost`) and needs an SFC build this Node suite does not have. What can be checked here is the part the
 * adapter validates — unique ids, labels an i18n lookup can try, a lazy factory per panel — plus the fact that the
 * driver declares the eight panels it advertises through `capabilities.panels`.
 *
 * The label check is the one that has teeth: a declaration is built outside any component instance, so its label
 * cannot be a `useI18n()` result. A key that is not under the driver's own namespace would render as itself in every
 * host that merged just this driver's bundle.
 */
import { describe, expect, it } from 'vitest'

import { declarations } from './panels'

describe('live2d panels', () => {
  it('declares appearance, parameters, motion, render, prompt, capabilities, studio and the inspector, in that order', () => {
    expect(declarations().map(panel => panel.id)).toEqual([
      'live2d-appearance',
      'live2d-parameters',
      'live2d-motion',
      'live2d-render',
      'live2d-prompt',
      'live2d-capabilities',
      'live2d-studio',
      'live2d-lhack',
    ])
  })

  it('labels every panel with a key under the driver namespace', () => {
    for (const panel of declarations()) {
      expect(panel.label.startsWith('model-drivers.live2d.')).toBe(true)
      expect(typeof panel.component).toBe('function')
    }
  })

  it('gives every panel a unique id', () => {
    const ids = declarations().map(panel => panel.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('does not restrict its panels to a surface', () => {
    // A profile is editable with no stage in the window, so a `surfaces` filter would hide the only UI that can edit
    // it. The host decides where a panel is offered; the driver does not narrow it without a reason.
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

    expect(declarations()).toHaveLength(8)
  })
})
