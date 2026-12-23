/**
 * The profile body: normalization, equality, and the framing maths.
 *
 * `computeFraming` is the one function in the driver whose output the user judges with their eyes, and it is
 * pure — height in, camera distance out — so the whole of the "why is the avatar tiny / huge / off-frame"
 * class of bug is reachable from a Node suite. The legacy rule (a third of the model height framed into the
 * 40° vertical fov) is what the assertions encode, because that is the number the shipped stage produces.
 *
 * The equality assertions carry the subtler contract (P3-D29): normalization **keeps explicit defaults**, so
 * `{ scale: 1 }` and `{}` draw the same but are different records, and a dirty-check that conflated them would
 * refuse to save the row it is showing.
 */
import { describe, expect, it } from 'vitest'

import { computeFraming, isProfileBodyEmpty, isProfileBodyEqual, normalizeProfileBody } from './profile'

describe('vrm profile body', () => {
  it('normalizes away everything the view cannot use', () => {
    expect(normalizeProfileBody(undefined)).toEqual({})
    expect(normalizeProfileBody(7)).toEqual({})
    expect(normalizeProfileBody({ garbage: true })).toEqual({})
    expect(normalizeProfileBody({ expression: '' })).toEqual({})
    expect(normalizeProfileBody({ expression: 3 })).toEqual({})
    expect(normalizeProfileBody({ meshVisibility: {} })).toEqual({})
    expect(normalizeProfileBody({
      meshVisibility: { Cape: 'no' },
    })).toEqual({})
    expect(normalizeProfileBody({
      meshVisibility: ['Cape'],
    })).toEqual({})
  })

  it('clamps every number into the range the view can draw', () => {
    expect(normalizeProfileBody({ scale: -1 })).toEqual({ scale: 0.25 })
    expect(normalizeProfileBody({ scale: 10 })).toEqual({ scale: 4 })
    expect(normalizeProfileBody({ rotationY: 400 })).toEqual({ rotationY: 360 })
    expect(normalizeProfileBody({ rotationY: -999 })).toEqual({ rotationY: -360 })
    expect(normalizeProfileBody({ offsetX: -9, offsetY: 9 })).toEqual({ offsetX: -2, offsetY: 2 })
  })

  it('keeps an explicit default as a stored value of its own', () => {
    // `{ scale: 1 }` draws like `{}` and is not equal to it: the record is the truth, and dropping the
    // distinction is how a dirty panel silently loses an edit.
    expect(normalizeProfileBody({ scale: 1 })).toEqual({ scale: 1 })
    expect(isProfileBodyEmpty(normalizeProfileBody({ scale: 1 }))).toBe(false)
    expect(isProfileBodyEqual(normalizeProfileBody({ scale: 1 }), {})).toBe(false)
  })

  it('separates bodies that differ only by a mesh toggle', () => {
    const left = normalizeProfileBody({
      meshVisibility: { Cape: false, Face: true },
    })
    expect(isProfileBodyEqual(left, {})).toBe(false)
    expect(isProfileBodyEqual(left, normalizeProfileBody({
      meshVisibility: { Cape: false, Face: true },
    }))).toBe(true)
    expect(isProfileBodyEqual(left, normalizeProfileBody({
      meshVisibility: { Cape: false },
    }))).toBe(false)
  })
})

describe('vrm framing', () => {
  const metrics = {
    height: 1.7,
    pivot: { x: 0, y: 1.4, z: 0 },
  }

  it('frames a third of the height into the 40° cone, like the legacy loader', () => {
    const framing = computeFraming(metrics)
    // The legacy distance rule: `size.y / 3` of subject fills the 40° vertical fov.
    const expected = (1.7 / 3) / Math.tan(20 * Math.PI / 180)
    expect(framing.distance).toBeCloseTo(expected, 5)
    expect(framing.lookAt).toEqual({ x: 0, y: 1.4, z: 0 })
    expect(framing.rotationY).toBe(0)
  })

  it('scales the camera distance, so scale 2 sits twice as far back', () => {
    const doubled = computeFraming({
      ...metrics,
      body: { scale: 2 },
    })
    const base = computeFraming(metrics)
    expect(doubled.distance).toBeCloseTo(base.distance * 2, 5)
    const close = computeFraming({
      ...metrics,
      body: { scale: 0.5 },
    })
    expect(close.distance).toBeCloseTo(base.distance * 0.5, 5)
  })

  it('shifts the look-at by height-relative offsets', () => {
    const framing = computeFraming({
      ...metrics,
      body: { offsetX: 0.1, offsetY: -0.2 },
    })
    expect(framing.lookAt.x).toBeCloseTo(0.17, 5)
    expect(framing.lookAt.y).toBeCloseTo(1.4 - 0.34, 5)
  })

  it('converts the turn to radians, so the view does no unit maths', () => {
    const framing = computeFraming({
      ...metrics,
      body: { rotationY: 90 },
    })
    expect(framing.rotationY).toBeCloseTo(Math.PI / 2, 5)
  })

  it('survives a degenerate model (zero height) without dividing by nothing', () => {
    const framing = computeFraming({
      height: 0,
      pivot: { x: 0, y: 0, z: 0 },
    })
    expect(Number.isFinite(framing.distance)).toBe(true)
    expect(framing.distance).toBeGreaterThan(0)
  })
})
