/**
 * The local vision tagger (WD), end to end.
 *
 * NOT RUN TODAY, and the reason is not this engine. Everything below the image
 * decode works: the model loads on WebGPU, the 395 MB fp32 graph runs, and the
 * tag vocabulary is fetched. What fails is `RawImage.fromURL`, the call the
 * engine uses to turn a picture into pixels:
 *
 *   RawImage.fromCanvas(canvas)  -> 512x512, 1,048,576 bytes  (correct)
 *   RawImage.fromURL(dataUrl)    -> 0x0,     1,048,576 bytes  (dimensions lost)
 *
 * The pixels are decoded; the width and height are not. The engine then builds a
 * zero-sized `ImageData` and the worker throws
 * `IndexSizeError: Failed to construct 'ImageData': The source width is zero`.
 * It is the same for a blob URL, and `src/capabilities.browser.test.ts` pins it
 * as a browser-capability defect so the day it is fixed this suite can be
 * un-skipped and the fix is obvious.
 *
 * `wd-convnext-tagger-v3` is the cheapest catalog entry that can load at all:
 * the WD14 v2 repositories are smaller but ship no `config.json`, which
 * `AutoConfig` treats as fatal, and no repository has a quantised export, which
 * is why this engine needs WebGPU rather than falling back to WASM.
 */

import { createLocalVisionEngine, LOCAL_VISION_ENGINE_MANIFEST } from '@proj-airi/inference-transformers/blip/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { expectOk, stamp } from './support/engine'
import { subjectCanvas } from './support/fixtures'
import { gpuFacts, gpuSkipReason } from './support/gpu'

import './support/runtime'

const gpu = gpuFacts()
const skip = gpuSkipReason(gpu, 'adapter')
const blocked = 'blocked by RawImage.fromURL returning 0x0 —see capabilities.browser.test.ts'

describe.skipIf(!gpu.available)(`the local vision tagger${skip ? ` (skipped: ${skip})` : ''}`, () => {
  describe.skip(blocked, () => {
    const engine = createLocalVisionEngine()
    let tags = ''

    beforeAll(async () => {
      const startedAt = Date.now()
      const activation = expectOk(
        await engine.activate({ model: 'SmilingWolf/wd-convnext-tagger-v3' }),
        'activate the wd tagger',
      )
      stamp(`tagger ready: ${JSON.stringify(activation.details)}`, startedAt)

      const png = await new Promise<Blob | null>(resolve => subjectCanvas(512, 512).toBlob(resolve, 'image/png'))
      if (!png)
        throw new Error('canvas.toBlob returned null')
      const imageUrl = URL.createObjectURL(png)

      tags = expectOk(await engine.convert({ imageUrl }), 'caption the image')
      URL.revokeObjectURL(imageUrl)
      stamp(`tags: ${tags.slice(0, 120)}`, startedAt)
    }, 1_800_000)

    it('declares itself a converter of images into text', () => {
      expect(LOCAL_VISION_ENGINE_MANIFEST.kind).toBe('convert')
      expect(LOCAL_VISION_ENGINE_MANIFEST.reads).toContain('image')
      expect(LOCAL_VISION_ENGINE_MANIFEST.writes).toBe('text')
    })

    it('returns a comma-separated tag list', () => {
      expect(typeof tags).toBe('string')
      expect(tags.length).toBeGreaterThan(0)

      const parts = tags.split(', ')
      expect(parts.length).toBeGreaterThanOrEqual(1)
      expect(parts.every(tag => tag.length > 0)).toBe(true)
      expect(tags.startsWith(',')).toBe(false)
      expect(tags.endsWith(',')).toBe(false)
    })

    it('tags with words, not ids', () => {
      // Tag names arrive with `_` replaced by spaces; a raw vocabulary index or an
      // empty sentence would fail this.
      expect(tags).toMatch(/[a-z]/i)
      expect(tags.split(', ').every(tag => !/^\d+$/.test(tag))).toBe(true)
    })
  })
})
