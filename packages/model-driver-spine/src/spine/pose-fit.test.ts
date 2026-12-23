/**
 * Placement and framing: the scene/character switch, percent offsets, the skin fallback chain, and the
 * preview constants — every number here is a legacy behavior with a reason recorded in Model.vue.
 */
import { describe, expect, it } from 'vitest'

import { parseModel0 } from './model0'
import {
  computePlacement,
  fitScale,
  framingBounds,
  modelHeightPx,
  pickVariantByName,
  portraitFit,
  PREVIEW_SETTLE_FRAMES,
  resolveOffset,
  resolveSkinName,
} from './pose-fit'

describe('resolveOffset', () => {
  it('percents resolve against the extent; junk is zero', () => {
    expect(resolveOffset('50%', 800)).toBe(400)
    expect(resolveOffset(30, 800)).toBe(30)
    expect(resolveOffset(undefined, 800)).toBe(0)
    expect(resolveOffset('nope', 800)).toBe(0)
  })
})

describe('computePlacement', () => {
  const bounds = {
    x: -80,
    y: 20,
    width: 160,
    height: 400,
  }

  it('character models stay root-relative, scale multiplied anyway', () => {
    const p = computePlacement({
      canvasWidth: 800,
      canvasHeight: 600,
      bounds,
      scaleFactor: 1,
      userScale: 2,
      offsetX: 10,
      offsetY: -5,
    })
    expect(p).toEqual({ x: 10, y: -5, scale: 2 })
  })

  it('scene models center the bbox with the 5% bottom pad', () => {
    const p = computePlacement({
      canvasWidth: 800,
      canvasHeight: 600,
      bounds,
      scaleFactor: 0.25,
      userScale: 1,
      offsetX: 0,
      offsetY: '10%',
    })
    // bbCenterX = -80+80 = 0; x = 0; y = -300 + 30 - 20*0.25 + 60
    expect(p.x).toBeCloseTo(0)
    expect(p.y).toBeCloseTo(-300 + 30 - 5 + 60)
    expect(p.scale).toBeCloseTo(0.25)
  })

  it('percent offsets on strings resolve against canvas, NaN-safe', () => {
    const p = computePlacement({
      canvasWidth: 1000,
      canvasHeight: 500,
      bounds,
      scaleFactor: 1,
      userScale: 1,
      offsetX: '-10%',
      offsetY: '%',
    })
    expect(p.x).toBe(-100)
    expect(p.y).toBe(0)
  })
})

describe('resolveSkinName', () => {
  it('requested wins, then Normal, then default, then first', () => {
    expect(resolveSkinName(['a', 'Normal', 'default'], 'a')).toBe('a')
    expect(resolveSkinName(['a', 'Normal', 'default'], 'ghost')).toBe('Normal')
    expect(resolveSkinName(['a', 'default'], undefined)).toBe('default')
    expect(resolveSkinName(['a'], 'b')).toBe('a')
    expect(resolveSkinName([], 'b')).toBeUndefined()
  })
})

describe('framing and fitting', () => {
  it('a degenerate measured box falls back to the 35%-anchor estimate', () => {
    const fb = framingBounds({ x: 0, y: 0, width: 0, height: 0 }, { viewportWidth: 512, viewportHeight: 768, skeletonHeight: 500 })
    expect(fb.width).toBeGreaterThan(0)
    expect(fb.y).toBeCloseTo(768 * 0.35 - 250)
    const ok = framingBounds({ x: 1, y: 2, width: 100, height: 200 }, { viewportWidth: 512, viewportHeight: 768 })
    expect(ok).toEqual({ x: 1, y: 2, width: 100, height: 200 })
  })

  it('fit scale picks the tight axis, applies padding, clamps to 0.01-10', () => {
    expect(fitScale(100, 200, 512, 768)).toBeCloseTo(Math.min(512 * 0.86 / 100, 768 * 0.86 / 200))
    expect(fitScale(100_000, 100_000, 512, 768)).toBe(0.01)
    expect(fitScale(0.1, 0.1, 512, 768)).toBe(10)
    expect(fitScale(0, 10, 512, 768)).toBe(1)
  })

  it('portrait fit centers the drawn box', () => {
    const f = portraitFit(200, 100)
    expect(f.drawW / f.drawH).toBeCloseTo(2)
    expect(f.drawX).toBeCloseTo((512 - f.drawW) / 2)
    expect(f.drawY).toBeCloseTo((768 - f.drawH) / 2)
  })

  it('model height estimate bounds at 140 CSS px and 90% of the canvas', () => {
    expect(modelHeightPx(600, 500, 1)).toBeCloseTo(Math.min(540, 500))
    expect(modelHeightPx(100, 500, 1)).toBe(140)
    expect(modelHeightPx(600, 0, 0)).toBeCloseTo(Math.min(540, 500))
  })

  it('the preview settles 15 frames before capture', () => {
    expect(PREVIEW_SETTLE_FRAMES).toBe(15)
  })
})

describe('pickVariantByName', () => {
  const variants = [
    { name: 'base' },
    { name: 'swimsuit' },
  ]
  it('empty/unknown names take the primary', () => {
    expect(pickVariantByName(variants, undefined)).toBe(variants[0])
    expect(pickVariantByName(variants, '')).toBe(variants[0])
    expect(pickVariantByName(variants, 'ghost')).toBe(variants[0])
    expect(pickVariantByName(variants, 'swimsuit')).toBe(variants[1])
    expect(pickVariantByName([], 'a')).toBeUndefined()
  })
})

describe('parseModel0', () => {
  it('reads scale_factor, hit-area names and motion keys; tolerates junk', () => {
    const m = parseModel0(JSON.stringify({
      options: { scale_factor: 0.35 },
      hit_areas: [
        { name: 'head' },
        { name: 'body' },
        {},
      ],
      motions: {
        tap_head: [
          { file: 't1', sound: 's1' },
        ],
      },
      sounds: { s1: 'x' },
    }))
    expect(m?.scaleFactor).toBe(0.35)
    expect(m?.hitAreaNames).toEqual(['head', 'body'])
    expect(m?.motionKeys).toEqual(['tap_head'])
    expect(m?.unused).toContain('sounds')
    expect(parseModel0(undefined)).toBeUndefined()
    expect(parseModel0('[')).toBeUndefined()
    expect(parseModel0(JSON.stringify({
      options: { scale_factor: -2 },
    }))?.scaleFactor).toBeUndefined()
  })
})
