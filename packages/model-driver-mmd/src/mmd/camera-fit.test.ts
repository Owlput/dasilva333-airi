/**
 * Camera fit and hit-test math (mmd/camera-fit.ts).
 *
 * The fit is the ported legacy two-axis rule (MMD.vue:382-425): a wide-haired model must not be cropped
 * horizontally the way a height-only fit crops it, and near/far must survive a model scaled to 0.01 without
 * depth fighting. The projection helpers are asserted against a hand-written fake camera, not Three's.
 */
import { describe, expect, it } from 'vitest'

import { computeCameraFit, ndcHitsBounds, projectBoundsToNdc } from './camera-fit'

const TALL = {
  size: { x: 1, y: 1.7, z: 1 },
  center: { x: 0, y: 0.85, z: 0 },
  fovDeg: 60,
  aspect: 16 / 9,
}

describe('computeCameraFit', () => {
  it('places the camera on +Z at the center height, looking back along -Z', () => {
    const fit = computeCameraFit(TALL)
    expect(fit.x).toBe(0)
    expect(fit.y).toBe(0.85)
    expect(fit.z).toBeGreaterThan(TALL.center.y * 0 + 1)
  })

  it('respects the legacy margin: doubling it doubles the distance', () => {
    const plain = computeCameraFit(TALL)
    const widened = computeCameraFit({ ...TALL, margin: 2.4 })
    expect(widened.z - TALL.center.z).toBeCloseTo(2 * (plain.z - TALL.center.z))
  })

  it('fits the wide axis, not just the tall one (a skirt model is width-bound)', () => {
    const tall = computeCameraFit({
      ...TALL,
      size: { x: 0.5, y: 3, z: 0.5 },
    })
    const wide = computeCameraFit({
      ...TALL,
      size: { x: 9, y: 0.5, z: 0.5 },
    })
    expect(wide.z).toBeGreaterThan(tall.z)
  })

  it('pulls farther back as the fov narrows', () => {
    const wide = computeCameraFit(TALL)
    const tele = computeCameraFit({ ...TALL, fovDeg: 30 })
    expect(tele.z).toBeGreaterThan(wide.z)
  })

  it('never degenerates: a zero-size model keeps a usable distance and finite planes', () => {
    const fit = computeCameraFit({
      size: { x: 0, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
      fovDeg: 60,
      aspect: 1,
    })
    expect(fit.z).toBeGreaterThanOrEqual(0.1 * 1.2)
    expect(fit.near).toBeGreaterThan(0)
    expect(fit.far).toBeGreaterThan(fit.near)
  })

  it('scales with the model (the profile transform multiplies size, the fit follows)', () => {
    const small = computeCameraFit({
      ...TALL,
      size: { x: 0.1, y: 0.17, z: 0.1 },
    })
    const big = computeCameraFit({
      ...TALL,
      size: { x: 10, y: 17, z: 10 },
    })
    expect(big.z / small.z).toBeCloseTo(100)
  })
})

describe('projectBoundsToNdc', () => {
  // A fake orthographic-ish camera: world x/y map to NDC at 1/10, z ignored.
  const project = (p: { x: number, y: number, z: number }) => ({ x: p.x / 10, y: p.y / 10, z: 0 })

  it('encloses all eight corners', () => {
    const bounds = projectBoundsToNdc(project, { x: -5, y: 0, z: -5 }, { x: 5, y: 20, z: 5 })
    expect(bounds).toEqual({
      minX: -0.5,
      maxX: 0.5,
      minY: 0,
      maxY: 2,
    })
  })

  it('gives up on non-finite projections instead of reporting a garbage rect', () => {
    expect(projectBoundsToNdc(() => ({ x: Number.NaN, y: 0, z: 0 }), { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 })).toBeUndefined()
  })
})

describe('ndcHitsBounds', () => {
  const rect = {
    minX: -0.5,
    maxX: 0.5,
    minY: 0,
    maxY: 2,
  }

  it('accepts inside points and edges, rejects outside ones', () => {
    expect(ndcHitsBounds({ x: 0, y: 1 }, rect)).toBe(true)
    expect(ndcHitsBounds({ x: -0.5, y: 2 }, rect)).toBe(true)
    expect(ndcHitsBounds({ x: 0.6, y: 1 }, rect)).toBe(false)
    expect(ndcHitsBounds({ x: 0, y: -0.1 }, rect)).toBe(false)
  })
})
