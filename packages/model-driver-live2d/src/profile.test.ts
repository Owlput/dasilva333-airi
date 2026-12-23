/**
 * The profile maths: the part of appearance that can be wrong without a WebGL context.
 *
 * `computeFit` is what puts a model in a box, so these cases are the ones that would otherwise only show up as "the
 * avatar is off screen" in a running app: the breathing room, the scale multiplier, the anchor line and the offsets.
 * `isProfileBodyEqual` is the appearance panel's draft-versus-record check (P3-D29), and it is here because the question
 * "is this the same appearance" is a property of a body, not of a component.
 */
import { describe, expect, it } from 'vitest'

import { computeFit, isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody } from './profile'

describe('live2d profile body', () => {
  it('keeps what it understands and clamps it into a usable range', () => {
    expect(normalizeProfileBody({
      scale: 99,
      opacity: -3,
      anchorY: 4,
      offsetX: 12.5,
      expression: 'happy',
    }))
      .toEqual({
        scale: 4,
        opacity: 0,
        anchorY: 1,
        offsetX: 12.5,
        expression: 'happy',
      })

    expect(normalizeProfileBody({ scale: 0 })).toEqual({ scale: 0.1 })
    expect(normalizeProfileBody({ scale: 'big', opacity: Number.NaN })).toEqual({})
  })

  it('treats anything unreadable as the default appearance rather than failing a profile', () => {
    expect(normalizeProfileBody(undefined)).toEqual({})
    expect(normalizeProfileBody(null)).toEqual({})
    expect(normalizeProfileBody('profile')).toEqual({})
    expect(normalizeProfileBody({ unknown: 1, expression: '' })).toEqual({})
  })

  it('knows when a body is worth writing', () => {
    expect(isProfileBodyEmpty({})).toBe(true)
    expect(isProfileBodyEmpty({ scale: 1 })).toBe(false)
    expect(isProfileBodyEmpty({ expression: 'happy' })).toBe(false)
  })

  it('answers whether a draft is the record it would overwrite', () => {
    // The case the panel exists for: nothing changed, so there is nothing to save.
    expect(isProfileBodyEqual({ scale: 1.5, opacity: 0.9 }, { opacity: 0.9, scale: 1.5 })).toBe(true)
    expect(isProfileBodyEqual({}, normalizeProfileBody({ scale: 'big' }))).toBe(true)
    // An explicit value and its absence are different records even when they draw the same, which is why the panel
    // compares members rather than the resulting look: a reset must still be saveable over an explicit default.
    expect(isProfileBodyEqual({}, { scale: 1 })).toBe(false)
    expect(isProfileBodyEqual({ scale: 1.5 }, { scale: 1.6 })).toBe(false)
    expect(isProfileBodyEqual({ expression: 'happy' }, { expression: 'sad' })).toBe(false)
    // Normalization first: a hand-edited value is compared as what the view would draw.
    expect(isProfileBodyEqual({ scale: 99 }, { scale: 4 })).toBe(true)
  })
})

describe('live2d fit', () => {
  it('fits a 2:1 model into a square box with breathing room, centred', () => {
    const fit = computeFit({
      box: { width: 400, height: 400 },
      content: { width: 200, height: 100 },
    })

    // Width is the constrained axis: 400 / 200 * 0.95.
    expect(fit.scale).toBeCloseTo(1.9, 6)
    expect(fit.x).toBe(200)
    expect(fit.y).toBe(200)
    expect(fit.opacity).toBe(1)
  })

  it('applies the profile scale as a multiplier on the fit, not as a replacement for it', () => {
    const base = computeFit({
      box: { width: 400, height: 400 },
      content: { width: 200, height: 100 },
    })
    const zoomed = computeFit({
      box: { width: 400, height: 400 },
      content: { width: 200, height: 100 },
      body: { scale: 2 },
    })

    expect(zoomed.scale).toBeCloseTo(base.scale * 2, 6)
  })

  it('places the model on the anchor line, then applies the offsets', () => {
    const fit = computeFit({
      box: { width: 400, height: 300 },
      content: { width: 100, height: 100 },
      body: { anchorY: 0.75, offsetX: -20, offsetY: 10 },
    })

    expect(fit.x).toBe(180)
    expect(fit.y).toBe(235)
  })

  it('survives a box or a model that reports nothing', () => {
    const fit = computeFit({
      box: { width: 0, height: 0 },
      content: { width: 0, height: 0 },
    })

    expect(Number.isFinite(fit.scale)).toBe(true)
    expect(fit.scale).toBeGreaterThan(0)
    expect(fit.x).toBeGreaterThan(0)
    expect(fit.y).toBeGreaterThan(0)
  })
})
