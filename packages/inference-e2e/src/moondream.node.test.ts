/**
 * Moondream2 on Node's execution provider, mirroring `moondream.browser.test.ts`.
 *
 * The browser suite proves the provider: a worker, an image URL, a generated answer
 * on whichever device the activation reports. This suite proves the model half —
 * the same 1.57 GB dtype mix (`embed_tokens` fp32, `vision_encoder` q8,
 * `decoder_model_merged` q4), the same `<image>` token expansion, the same prompt
 * format — on `onnxruntime-node`, with the picture built in memory instead of on
 * a canvas.
 *
 * It is the slow suite in this package by design: a 0.9B decoder generating tokens
 * is measured in seconds per token on the CPU provider (58 s for 24 tokens) and
 * halves under `AIRI_E2E_GPU=1`, where DirectML on the discrete adapter is the one
 * provider that pays for its session-setup cost. The token budget is 24 rather
 * than the worker's 128 for that reason, and the assertion is about the answer
 * being words rather than about any particular word — the fixture is a coloured
 * disc, not a photograph.
 *
 * What it cannot prove: the worker's prompt-echo stripping and its
 * `disposeTensors` cleanup are provider code, asserted in the browser suite.
 */

import { AutoProcessor, AutoTokenizer, Moondream1ForConditionalGeneration, RawImage } from '@huggingface/transformers'
import { beforeAll, describe, expect, it } from 'vitest'

import { NODE_DEVICE_OPTIONS } from './support/node-device'
import { stamp } from './support/provider'

const MODEL_ID = 'Xenova/moondream2'
const SIZE = 512
const QUESTION = 'What single object is in this image?'
/** CPU decoding: the browser worker allows 128, which would be minutes here. */
const MAX_NEW_TOKENS = 24

let answer = ''
let imageTokens = 0

/** The same coloured background and solid subject disc the other fixtures draw. */
function subjectPixels(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4)
  const radius = Math.min(width, height) / 3
  const centre = width / 2

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4
      const inside = (x - centre) ** 2 + (y - centre) ** 2 <= radius ** 2
      data[offset] = inside ? 242 : 63
      data[offset + 1] = inside ? 200 : 111
      data[offset + 2] = inside ? 160 : 168
      data[offset + 3] = 255
    }
  }

  return data
}

beforeAll(async () => {
  const startedAt = Date.now()
  const model = await Moondream1ForConditionalGeneration.from_pretrained(MODEL_ID, {
    // The worker's dtype mix, so the bytes under test are the bytes that ship.
    dtype: { embed_tokens: 'fp32', vision_encoder: 'q8', decoder_model_merged: 'q4' },
    ...NODE_DEVICE_OPTIONS,
  })
  const processor = await AutoProcessor.from_pretrained(MODEL_ID, {})
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID, {})
  stamp('moondream2 ready', startedAt)

  const image = new RawImage(subjectPixels(SIZE, SIZE), SIZE, SIZE, 4)
  const visionInputs = await processor(image)

  // The graph takes one `<image>` placeholder per vision token, which the caller
  // has to know before building the prompt. The worker caches it after the first
  // call for the same reason.
  const features = await model.sessions.vision_encoder.run({ pixel_values: visionInputs.pixel_values })
  imageTokens = features.image_features.dims[1] as number
  stamp(`vision encoder: ${imageTokens} image tokens`, startedAt)

  const textInputs = await tokenizer(
    `${'<image>'.repeat(imageTokens)}\n\nQuestion: ${QUESTION}\n\nAnswer:`,
  )

  const output: any = await model.generate({
    ...visionInputs,
    ...textInputs,
    max_new_tokens: MAX_NEW_TOKENS,
    do_sample: false,
  })
  stamp('generated', startedAt)

  const decoded = tokenizer.batch_decode(output, { skip_special_tokens: false }) as string[]
  const raw = decoded[0] ?? ''
  const answerIndex = raw.lastIndexOf('Answer:')
  answer = (answerIndex >= 0
    ? raw.slice(answerIndex + 'Answer:'.length)
    : raw)
    .replace(/<\|endoftext\|>/g, '')
    .trim()
  stamp(`answer: "${answer}"`, startedAt)
}, 3_600_000)

describe('moondream2 on onnxruntime-node', () => {
  it('expands the image into the vision encoder\'s token count', () => {
    // 512x512 at Moondream's 14-pixel patches; a broken vision encoder would
    // answer zero or one and the prompt would be malformed.
    expect(imageTokens).toBeGreaterThan(1)
  })

  it('describes the picture rather than returning an empty string', () => {
    expect(answer.length).toBeGreaterThan(0)
    expect(answer).toMatch(/[a-z]/i)
    expect(answer).not.toMatch(/<\|endoftext\|>/)
    expect(answer).not.toContain('Question:')
  })
})
