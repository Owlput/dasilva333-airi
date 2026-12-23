/**
 * Contract compatibility: patch either way, exact minor below 1.0, older minor from 1.0, and no pre-1.0/1.0+ pairing.
 */
import type { ModelDriverContractVersion } from './contract/shared'

import { describe, expect, it } from 'vitest'

import { formatContractVersion, isContractCompatible } from './compatibility'
import { ContractFailureCode, MODEL_DRIVER_CONTRACT_VERSION } from './contract/shared'

const v = (major: number, minor: number, patch = 0): ModelDriverContractVersion => ({ major, minor, patch })

describe('contract version formatting', () => {
  it('writes all three components as a semantic version', () => {
    expect(formatContractVersion(v(1, 0, 0))).toBe('1.0.0')
    expect(formatContractVersion(v(2, 10, 3))).toBe('2.10.3')
    expect(formatContractVersion(v(1, 2, 0))).not.toBe('1.20.0')
  })
})

describe('contract compatibility: a patch difference is compatible', () => {
  it('accepts a newer patch below 1.0, and an older one', () => {
    expect(isContractCompatible(v(0, 1, 3), v(0, 1, 0)).ok).toBe(true)
    expect(isContractCompatible(v(0, 1, 0), v(0, 1, 3)).ok).toBe(true)
  })

  it('accepts a newer patch from 1.0, and an older one', () => {
    expect(isContractCompatible(v(1, 4, 9), v(1, 4, 0)).ok).toBe(true)
    expect(isContractCompatible(v(1, 4, 0), v(1, 4, 9)).ok).toBe(true)
  })

  it('returns the declaration it read, patch included', () => {
    expect(isContractCompatible(v(0, 1, 4), v(0, 1, 0))).toEqual({
      ok: true,
      value: { major: 0, minor: 1, patch: 4 },
    })
  })
})

describe('contract compatibility: below 1.0', () => {
  it('accepts the same minor and returns the declaration it read', () => {
    const accepted = isContractCompatible(v(0, 1), v(0, 1))

    expect(accepted).toEqual({
      ok: true,
      value: { major: 0, minor: 1, patch: 0 },
    })
  })

  it('refuses any other minor, in both directions', () => {
    for (const declared of [
      v(0, 0),
      v(0, 2),
      v(0, 11),
    ]) {
      const refused = isContractCompatible(declared, v(0, 1))

      expect(refused.ok).toBe(false)
      if (refused.ok)
        continue
      expect(refused.error.code).toBe(ContractFailureCode.CONTRACT_VERSION_MISMATCH)
      expect(refused.error.message).toContain('below 1.0 the minor version must match exactly')
      // The message is presented to a user, so both revisions have to be legible in it.
      expect(refused.error.message).toContain(formatContractVersion(declared))
      expect(refused.error.message).toContain('0.1.0')
    }
  })

  it('compares against this build\'s own contract version when no host is given', () => {
    expect(isContractCompatible(MODEL_DRIVER_CONTRACT_VERSION).ok).toBe(true)
    expect(isContractCompatible(v(MODEL_DRIVER_CONTRACT_VERSION.major, MODEL_DRIVER_CONTRACT_VERSION.minor + 1)).ok).toBe(false)
  })
})

describe('contract compatibility: from 1.0', () => {
  it('accepts an older minor of the same major', () => {
    expect(isContractCompatible(v(2, 0), v(2, 3)).ok).toBe(true)
    expect(isContractCompatible(v(2, 3), v(2, 3)).ok).toBe(true)
  })

  it('refuses a newer minor of the same major', () => {
    const refused = isContractCompatible(v(2, 4), v(2, 3))

    expect(refused.ok).toBe(false)
    if (refused.ok)
      return
    expect(refused.error.code).toBe(ContractFailureCode.CONTRACT_VERSION_MISMATCH)
    expect(refused.error.message).toContain('newer than this build')
  })

  it('refuses a different major', () => {
    for (const declared of [
      v(1, 3),
      v(3, 0),
    ]) {
      const refused = isContractCompatible(declared, v(2, 3))

      expect(refused.ok).toBe(false)
      if (refused.ok)
        continue
      expect(refused.error.message).toContain('the major version must match')
    }
  })
})

describe('contract compatibility: the pre-1.0 boundary', () => {
  it('refuses to pair a draft revision with a published one, whichever side is which', () => {
    for (const [declared, host] of [
      [
        v(1, 0),
        v(0, 9),
      ],
      [
        v(0, 9),
        v(1, 0),
      ],
    ] as const) {
      const refused = isContractCompatible(declared, host)

      expect(refused.ok).toBe(false)
      if (refused.ok)
        continue
      expect(refused.error.code).toBe(ContractFailureCode.CONTRACT_VERSION_MISMATCH)
      expect(refused.error.message).toContain('cannot be paired with a 1.0-or-later one')
    }
  })
})
