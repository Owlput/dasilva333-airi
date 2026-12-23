/**
 * The profile body: normalization, the dirty check, and the group transform.
 *
 * The semantics that bite are the same ones VRM's suite names: an explicit default is still a change
 * (P3-D29 — a panel that conflates them refuses to save what it is showing), out-of-range values clamp
 * instead of crashing the view, and the transform conversion (degrees→radians) must not leak into storage.
 */
import { describe, expect, it } from 'vitest'

import {
  computeTransform,
  isProfileBodyEmpty,
  isProfileBodyEqual,
  MMD_DEFAULT_TRANSFORM,
  normalizeProfileBody,
} from './profile'

describe('normalizeProfileBody', () => {
  it('drops junk input to an empty body', () => {
    expect(normalizeProfileBody(undefined)).toEqual({})
    expect(normalizeProfileBody('nope')).toEqual({})
    expect(normalizeProfileBody({ scale: Number.NaN, offsetX: '2' })).toEqual({})
  })

  it('clamps the placement members into their ranges', () => {
    const body = normalizeProfileBody({
      scale: 99,
      offsetX: -100,
      offsetY: 100,
      rotationY: 720,
    })
    expect(body).toEqual({
      scale: 2,
      offsetX: -20,
      offsetY: 20,
      rotationY: 360,
    })
  })

  it('keeps explicit defaults (0.1 scale is a decision, not an absence)', () => {
    expect(normalizeProfileBody({ scale: 0.1, offsetX: 0 })).toEqual({ scale: 0.1, offsetX: 0 })
  })

  it('filters the record maps: empty names, junk values, empty results disappear', () => {
    const body = normalizeProfileBody({
      materialOpacity: { '肌': 0.5, '': 1, '服': 'x', '髪': 3 },
      morphOverrides: { 'blink': 'ウィンク', '': 'x', 'smile': '' },
    })
    expect(body.materialOpacity).toEqual({ 肌: 0.5, 髪: 1 })
    expect(body.morphOverrides).toEqual({ blink: 'ウィンク' })
    expect(normalizeProfileBody({ materialOpacity: {} }).materialOpacity).toBeUndefined()
  })

  it('drops empty strings from the name members', () => {
    expect(normalizeProfileBody({ expression: '', idleMotion: '' })).toEqual({})
  })
})

describe('isProfileBodyEmpty', () => {
  it('is true only for a body that changes nothing', () => {
    expect(isProfileBodyEmpty({})).toBe(true)
    expect(isProfileBodyEmpty({ materialOpacity: {} })).toBe(true)
    expect(isProfileBodyEmpty({ scale: 0.1 })).toBe(false)
    expect(isProfileBodyEmpty({ idleMotion: '轮回' })).toBe(false)
  })
})

describe('isProfileBodyEqual', () => {
  it('normalizes before comparing', () => {
    expect(isProfileBodyEqual({ scale: 99 }, { scale: 2 })).toBe(true)
  })

  it('treats an explicit default as different from an absent member (P3-D29)', () => {
    expect(isProfileBodyEqual({ scale: 0.1 }, {})).toBe(false)
  })

  it('compares the record maps by key union', () => {
    expect(isProfileBodyEqual({
      materialOpacity: { a: 1 },
    }, {
      materialOpacity: { a: 1, b: 1 },
    })).toBe(false)
    expect(isProfileBodyEqual({
      morphOverrides: { smile: '笑い' },
    }, {
      morphOverrides: { smile: '笑い' },
    })).toBe(true)
  })
})

describe('computeTransform', () => {
  it('falls back to the view-control defaults (scale 0.1, not 1)', () => {
    expect(computeTransform(undefined)).toEqual(MMD_DEFAULT_TRANSFORM)
    expect(computeTransform({})).toEqual(MMD_DEFAULT_TRANSFORM)
    expect(MMD_DEFAULT_TRANSFORM.scale).toBe(0.1)
  })

  it('converts degrees to radians for the view', () => {
    expect(computeTransform({ rotationY: 180 }).rotationY).toBeCloseTo(Math.PI)
    expect(computeTransform({ rotationY: -90 }).rotationY).toBeCloseTo(-Math.PI / 2)
  })

  it('passes placement numbers through unconverted', () => {
    const transform = computeTransform({ scale: 0.5, offsetX: 3, offsetY: -2 })
    expect(transform).toEqual({
      scale: 0.5,
      offsetX: 3,
      offsetY: -2,
      rotationY: 0,
    })
  })
})
