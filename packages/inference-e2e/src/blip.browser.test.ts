/**
 * The local vision tagger (WD), end to end.
 *
 * Everything here is real: the 395 MB fp32 graph loads on WebGPU, the tag
 * vocabulary is fetched, `RawImage.fromURL` decodes the picture, and the tags are
 * read back from the worker.
 *
 * This suite did not run for a while, and the reason was never this engine:
 * `RawImage.fromURL` returned a 0x0 image (pixels decoded, dimensions lost),
 * because `patches/@huggingface__transformers.patch` closed the `ImageBitmap`
 * before reading its width and height back — and a closed bitmap reports 0. The
 * patch captures the dimensions first now, so the engine gets the pixels and the
 * size. `capabilities.browser.test.ts` asserts that decode directly, so a
 * regression fails a 2 ms test instead of this 395 MB one.
 *
 * `wd-convnext-tagger-v3` is the cheapest catalog entry that can load at all:
 * the WD14 v2 repositories are smaller but ship no `config.json`, which
 * `AutoConfig` treats as fatal, and no repository has a quantised export, which
 * is why this engine needs WebGPU rather than falling back to WASM.
 */

import { settle } from '@proj-airi/inference-sdk/engine-contract'
import { createLocalVisionEngine, LOCAL_VISION_ENGINE_MANIFEST } from '@proj-airi/inference-transformers/blip/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveText } from './support/artifacts'
import { expectOk, stamp } from './support/engine'
import { subjectCanvas } from './support/fixtures'
import { gpuFacts } from './support/gpu'

import './support/runtime'

const gpu = gpuFacts()

if (!gpu.available) {
  // No adapter. The suite cannot tag anything, but it can — and should — assert
  // *how* the engine says no. The WASM path used to be attempted anyway, ask for
  // `model_quantized.onnx` (which no tagger repository ships), and surface the
  // resulting 404 as a bare "Failed to fetch", indistinguishable from a network
  // fault. The refusal is the behaviour worth pinning here.
  describe('the local vision tagger without an adapter', () => {
    it('declares the WebGPU requirement that the refusal enforces', () => {
      expect(LOCAL_VISION_ENGINE_MANIFEST.requirements.webgpu).toBe(true)
    })

    it('refuses to load, and names WebGPU as the reason', async () => {
      const engine = createLocalVisionEngine()
      const result = await engine.activate({ model: 'SmilingWolf/wd-convnext-tagger-v3' })

      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.code).toBe('LOAD_FAILED')
        expect(result.error.message).toMatch(/requires a WebGPU adapter/)
        // The tell-tale of the old failure mode: a missing file reported as a
        // transport error.
        expect(result.error.message).not.toMatch(/failed to fetch/i)
      }
    })
  })
}
else {
  describe('the local vision tagger', () => {
    describe('converting a picture into tags', () => {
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

        tags = await settle(engine.invoke({ imageUrl }))
        URL.revokeObjectURL(imageUrl)
        stamp(`tags: ${tags.slice(0, 120)}`, startedAt)
        await preserveText('blip', 'tags', tags)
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
}
