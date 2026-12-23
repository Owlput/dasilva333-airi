/**
 * MODNet background removal on Node's execution provider, mirroring
 * `background-removal.browser.test.ts`.
 *
 * The browser suite proves the whole provider: a worker, an `ImageData` in, a mask
 * buffer out, and the client compositing it into RGBA. This suite proves the part
 * that is the model — the same 25.9 MB fp32 graph, the same processor, the same
 * `RawImage.fromTensor(...).resize(...)` — on `onnxruntime-node`, with the pixels
 * built in memory instead of on a canvas.
 *
 * The interesting property is not "a mask came back" but "the mask is a matte":
 * a constant buffer passes a shape check and fails the comparison between the
 * subject and the background behind it. The colour pass-through is the client's
 * compositing, so it stays in the browser suite.
 */

import { AutoModel, AutoProcessor, RawImage } from '@huggingface/transformers'
import { beforeAll, describe, expect, it } from 'vitest'

import { NODE_DEVICE_OPTIONS } from './support/node-device'
import { stamp } from './support/provider'

const MODEL_ID = 'Xenova/modnet'
const WIDTH = 256
const HEIGHT = 256

// `any`: the library's `AllTasks`/model return types are too large to resolve
// against declared interfaces here (TS2590), the same reason the worker leaves
// its model untyped.
let model: any
let processor: any

let pixels: Uint8Array = new Uint8Array()
let mask: Uint8Array = new Uint8Array()
let maskWidth = 0
let maskHeight = 0

/**
 * A coloured background with a solid subject disc in the middle.
 *
 * The browser fixture draws this on a canvas; the bytes are the same idea, which
 * is what makes the two suites comparable without sharing a rasteriser.
 */
function subjectPixels(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4)
  const radius = Math.min(width, height) / 3
  const centreX = width / 2
  const centreY = height / 2

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4
      const inside = (x - centreX) ** 2 + (y - centreY) ** 2 <= radius ** 2
      data[offset] = inside ? 242 : 63
      data[offset + 1] = inside ? 200 : 111
      data[offset + 2] = inside ? 160 : 168
      data[offset + 3] = 255
    }
  }

  return data
}

/** Mean mask value over a region, which is how "subject" and "background" compare. */
function meanOver(region: (x: number, y: number) => boolean): number {
  let sum = 0
  let count = 0
  for (let y = 0; y < maskHeight; y++) {
    for (let x = 0; x < maskWidth; x++) {
      if (!region(x, y))
        continue
      sum += mask[y * maskWidth + x]
      count++
    }
  }
  return count
    ? sum / count
    : 0
}

beforeAll(async () => {
  const startedAt = Date.now()
  model = await AutoModel.from_pretrained(MODEL_ID, NODE_DEVICE_OPTIONS)
  processor = await AutoProcessor.from_pretrained(MODEL_ID, {})
  stamp('modnet ready', startedAt)

  pixels = subjectPixels(WIDTH, HEIGHT)
  const image = new RawImage(pixels, WIDTH, HEIGHT, 4)

  const { pixel_values } = await processor(image)
  const { output } = await model({ input: pixel_values })

  const matte = await RawImage.fromTensor(output[0].mul(255).to('uint8')).resize(WIDTH, HEIGHT)
  mask = new Uint8Array(matte.data.buffer)
  maskWidth = matte.width
  maskHeight = matte.height
  stamp(`mask ${maskWidth}x${maskHeight}, ${mask.length} bytes`, startedAt)
})

describe('modnet on onnxruntime-node', () => {
  it('answers a mask at the input\'s size', () => {
    expect(maskWidth).toBe(WIDTH)
    expect(maskHeight).toBe(HEIGHT)
    expect(mask.length).toBe(WIDTH * HEIGHT)
  })

  it('is a matte rather than a constant', () => {
    let min = 255
    let max = 0
    for (const value of mask) {
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
    expect(max - min).toBeGreaterThan(32)
  })

  it('scores the subject above the background behind it', () => {
    const radius = Math.min(WIDTH, HEIGHT) / 4
    const subject = meanOver((x, y) => (x - WIDTH / 2) ** 2 + (y - HEIGHT / 2) ** 2 <= radius ** 2)
    const background = meanOver((x, y) => x < WIDTH / 8 && y < HEIGHT / 8)

    expect(subject).toBeGreaterThan(background)
    expect(subject - background).toBeGreaterThan(32)
  })

  it('leaves the caller\'s pixels untouched', () => {
    const before = Array.from(pixels)
    expect(before).toEqual(Array.from(subjectPixels(WIDTH, HEIGHT)))
  })
})
