/**
 * The profile body: what survives a hostile read, and what counts as a change.
 *
 * The body is the one piece of driver state the host stores opaquely and legacy data seeds — so the
 * normalization tests are the migration tests in miniature: percent strings pass, junk drops, out-of-range
 * clamps, and the `spine:` idle-cycle prefix is unpacked on the way in.
 */
import { describe, expect, it } from 'vitest'

import { isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody, profilePlacement } from './profile'

describe('normalizeProfileBody', () => {
  it('turns junk into the default look', () => {
    expect(normalizeProfileBody(undefined)).toEqual({})
    expect(normalizeProfileBody('nope')).toEqual({})
    expect(normalizeProfileBody({ scale: Number.NaN, offsetX: 'far' })).toEqual({})
  })

  it('keeps percent-string offsets and rejects other strings', () => {
    expect(normalizeProfileBody({ offsetX: '12%', offsetY: ' -3.5% ' }).offsetX).toBe('12%')
    expect(normalizeProfileBody({ offsetY: ' -3.5% ' }).offsetY).toBe('-3.5%')
    expect(normalizeProfileBody({ offsetX: '12px' })).toEqual({})
  })

  it('clamps numbers to ranges the view can draw with', () => {
    const clamped = normalizeProfileBody({
      scale: 99,
      offsetX: 90_000,
      offsetY: -90_000,
      animationSpeed: 99,
    })
    expect(clamped.scale).toBe(10)
    expect(clamped.offsetX).toBe(20_000)
    expect(clamped.offsetY).toBe(-20_000)
    expect(clamped.animationSpeed).toBe(4)
    expect(normalizeProfileBody({ scale: 0.001 }).scale).toBe(0.01)
    expect(normalizeProfileBody({ animationSpeed: 0 }).animationSpeed).toBe(0.1)
  })

  it('strips the host `spine:` prefix from idle-cycle names and drops empties', () => {
    const normalized = normalizeProfileBody({
      idleAnimations: ['spine:walk', '', 'stand', 7],
    })
    expect(normalized.idleAnimations).toEqual(['walk', 'stand'])
    expect(normalizeProfileBody({
      idleAnimations: ['spine:'],
    }).idleAnimations).toBeUndefined()
  })

  it('drops empty strings rather than storing a zero-length name', () => {
    expect(normalizeProfileBody({
      variant: '',
      skin: '',
      idle: '',
      expression: '',
    })).toEqual({})
  })
})

describe('isProfileBodyEmpty / isProfileBodyEqual', () => {
  it('treats the default look as empty', () => {
    expect(isProfileBodyEmpty({})).toBe(true)
    expect(isProfileBodyEmpty({ idleAnimations: [] })).toBe(true)
    expect(isProfileBodyEmpty({ scale: 1 })).toBe(false)
  })

  it('counts an explicit default as a change (absent is a value of its own, P3-D29)', () => {
    expect(isProfileBodyEqual({}, { scale: 1 })).toBe(false)
    expect(isProfileBodyEqual({ scale: 1 }, { scale: 1 })).toBe(true)
  })

  it('compares idle cycles order-sensitively', () => {
    expect(isProfileBodyEqual({
      idleAnimations: ['a', 'b'],
    }, {
      idleAnimations: ['b', 'a'],
    })).toBe(false)
    expect(isProfileBodyEqual({
      idleAnimations: ['spine:a', 'b'],
    }, {
      idleAnimations: ['a', 'b'],
    })).toBe(true)
  })
})

describe('profilePlacement', () => {
  it('fills the identity placement for an absent body', () => {
    expect(profilePlacement(undefined)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 })
    expect(profilePlacement({})).toEqual({ scale: 1, offsetX: 0, offsetY: 0 })
  })

  it('passes percent strings through untouched', () => {
    expect(profilePlacement({ offsetX: '10%' })).toEqual({ scale: 1, offsetX: '10%', offsetY: 0 })
  })
})
