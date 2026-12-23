import type { ProviderSettingsDeclaration } from './settings'

import { describe, expect, it } from 'vitest'

import { readConfigValues } from './settings'

/** The shape a remote chat provider's knobs actually take. */
const declaration: ProviderSettingsDeclaration = {
  fields: [
    {
      id: 'reasoningEffort',
      label: 'settings.provider.reasoningEffort',
      kind: 'select',
      options: [
        { value: 'low', label: 'settings.provider.reasoningEffort.low' },
        { value: 'high', label: 'settings.provider.reasoningEffort.high' },
      ],
      default: 'low',
    },
    {
      id: 'numCtx',
      label: 'settings.provider.numCtx',
      kind: 'number',
      integer: true,
      min: 512,
      max: 131072,
      default: 8192,
    },
    {
      id: 'beta',
      label: 'settings.provider.beta',
      kind: 'boolean',
      default: false,
    },
    {
      id: 'prefix',
      label: 'settings.provider.prefix',
      kind: 'string',
      pattern: '^[a-z]+$',
      maxLength: 8,
    },
  ],
}

describe('provider settings', () => {
  it('fills defaults and coerces what a form produced', () => {
    const { values, issues } = readConfigValues(declaration, { numCtx: '4096', beta: 'on', prefix: 'abc' })

    // A form hands over strings; the declaration is the only place that knows what
    // they mean. Defaults fill the rest before validation, never after.
    expect(issues).toEqual([])
    expect(values).toEqual({
      reasoningEffort: 'low',
      numCtx: 4096,
      beta: true,
      prefix: 'abc',
    })
  })

  it('drops a stored value no field declares', () => {
    const { values } = readConfigValues(declaration, { reasoningEffort: 'high', leftover: 'x' })

    expect(values).toEqual({ reasoningEffort: 'high', numCtx: 8192, beta: false })
  })

  it('requires what a field says is required', () => {
    const required: ProviderSettingsDeclaration = {
      fields: [
        {
          id: 'apiBase',
          label: 'settings.provider.apiBase',
          kind: 'string',
          required: true,
        },
      ],
    }

    const { values, issues } = readConfigValues(required, {})

    expect(issues).toMatchObject([
      { field: 'apiBase', code: 'REQUIRED', message: 'required' },
    ])
    expect(values).toEqual({})
  })

  it('reports a value that cannot be the kind it declares', () => {
    const { issues } = readConfigValues(declaration, { numCtx: 'many', beta: 'maybe' })

    expect(issues).toMatchObject([
      { field: 'numCtx', code: 'INVALID_KIND' },
      { field: 'beta', code: 'INVALID_KIND', message: 'must be true or false' },
    ])
  })

  it('checks a number against its bounds and its granularity', () => {
    expect(readConfigValues(declaration, { numCtx: 100 }).issues).toMatchObject([
      { field: 'numCtx', code: 'BELOW_MIN' },
    ])
    expect(readConfigValues(declaration, { numCtx: 200_000 }).issues).toMatchObject([
      { field: 'numCtx', code: 'ABOVE_MAX' },
    ])
    expect(readConfigValues(declaration, { numCtx: 1024.5 }).issues).toMatchObject([
      { field: 'numCtx', code: 'INVALID_INTEGER' },
    ])
  })

  it('checks a select against its options and a string against its form', () => {
    expect(readConfigValues(declaration, { reasoningEffort: 'medium' }).issues)
      .toMatchObject([
        { field: 'reasoningEffort', code: 'INVALID_OPTION' },
      ])
    expect(readConfigValues(declaration, { prefix: 'ABC' }).issues)
      .toMatchObject([
        { field: 'prefix', code: 'INVALID_PATTERN' },
      ])
    expect(readConfigValues(declaration, { prefix: 'abcdefghij' }).issues)
      .toMatchObject([
        { field: 'prefix', code: 'TOO_LONG' },
      ])
  })

  it('validates a default like a supplied value', () => {
    const { issues } = readConfigValues({
      fields: [
        {
          id: 'numCtx',
          label: 'settings.provider.numCtx',
          kind: 'number',
          min: 512,
          default: 100,
        },
      ],
    }, {})

    expect(issues).toMatchObject([
      { field: 'numCtx', code: 'BELOW_MIN' },
    ])
  })

  it('does not throw while drawing a form when the declaration itself is broken', () => {
    // The provider's own malformed pattern is its bug, not the host's: a form must
    // still render. The provider's suite is where that declaration should fail.
    const { issues } = readConfigValues({
      fields: [
        {
          id: 'prefix',
          label: 'settings.provider.prefix',
          kind: 'string',
          pattern: '(',
        },
      ],
    }, { prefix: 'abc' })

    expect(issues).toEqual([])
  })
})
