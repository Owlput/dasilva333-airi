/**
 * The attention guard's model stage on Node's execution provider.
 *
 * This provider is the one whose model code is already factored out of its worker:
 * `attention-guard/engine/vision.ts` holds the CLIP embedding, the unit-norm
 * helpers, the novelty geometry and the zero-shot salience classifier, and it
 * takes the device as a parameter instead of reading a browser. So the Node suite
 * drives that exact module — not a copy of it — with `'cpu'`, and the properties
 * the cascade depends on are measured without a worker or a tesseract instance.
 *
 * What stays in the browser suite: the cascade itself (perceptual-hash
 * short-circuit, OCR, promote/summarise). `stage1Ms === 0` for a repeated frame is
 * a statement about the *policy*, and re-testing it here would mean reimplementing
 * the worker's sequencing.
 */

import { RawImage } from '@huggingface/transformers'
import {
  calculateCosineSimilarity,
  centroidOf,
  classifyZeroShot,
  CLIP_EMBEDDING_DIMS,
  getVisionEmbedding,
} from '@proj-airi/inference-transformers/attention-guard/engine/vision'
import { beforeAll, describe, expect, it } from 'vitest'

import { stamp } from './support/provider'

const SIZE = 384

let subject: Float32Array
let shifted: Float32Array
let other: Float32Array

/**
 * Three frames, built in memory.
 *
 * `subject` and `shifted` are the same scene a few pixels apart — the kind of
 * change a screen makes constantly; `other` is a different scene entirely. That
 * is the distinction the novelty score has to preserve.
 */
function frame(kind: 'subject' | 'shifted' | 'other'): RawImage {
  const data = new Uint8Array(SIZE * SIZE * 4)
  const centre = SIZE / 2
  const radius = SIZE / 3
  const discX = kind === 'shifted' ? centre + 12 : centre

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const offset = (y * SIZE + x) * 4
      const disc = (x - discX) ** 2 + (y - centre) ** 2 <= radius ** 2
      const striped = Math.floor((x + y) / 24) % 2 === 0

      if (kind === 'other') {
        data[offset] = striped ? 245 : 20
        data[offset + 1] = striped ? 245 : 20
        data[offset + 2] = striped ? 245 : 20
      }
      else if (disc) {
        data[offset] = 242
        data[offset + 1] = 200
        data[offset + 2] = 160
      }
      else {
        data[offset] = 63
        data[offset + 1] = 111
        data[offset + 2] = 168
      }
      data[offset + 3] = 255
    }
  }

  return new RawImage(data, SIZE, SIZE, 4)
}

beforeAll(async () => {
  const startedAt = Date.now()
  // `'cpu'` even under `AIRI_E2E_GPU=1`: the provider module takes a device but no
  // `session_options`, so it cannot pin the dedicated DirectML adapter, and the
  // default DML adapter on a hybrid machine is the integrated one. CLIP is 155 MB
  // and this suite is under 5 s; the browser suite is where the GPU path runs.
  subject = await getVisionEmbedding(frame('subject'), 'cpu')
  shifted = await getVisionEmbedding(frame('shifted'), 'cpu')
  other = await getVisionEmbedding(frame('other'), 'cpu')
  stamp('clip vision embeddings ready', startedAt)
})

describe('the attention guard\'s CLIP stage on onnxruntime-node', () => {
  it('embeds a frame into a unit vector of the model\'s width', () => {
    for (const vector of [subject, shifted, other]) {
      expect(vector).toHaveLength(CLIP_EMBEDDING_DIMS)

      const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
      expect(magnitude).toBeGreaterThan(0.99)
      expect(magnitude).toBeLessThan(1.01)
    }
  })

  it('keeps a small change closer than a different scene', () => {
    // The novelty score is only meaningful if this ordering holds: a screen that
    // shifted a few pixels must read as more similar than an unrelated one.
    const smallChange = calculateCosineSimilarity(subject, shifted)
    const differentScene = calculateCosineSimilarity(subject, other)

    expect(smallChange).toBeGreaterThan(differentScene)
    expect(smallChange).toBeGreaterThan(0.5)
  })

  it('scores a frame against every salience label and a computed margin', async () => {
    const result = await classifyZeroShot(subject, 'cpu')
    const labels = Object.keys(result.scores)

    expect(labels).toHaveLength(4)
    for (const label of labels) {
      expect(Number.isFinite(result.scores[label as keyof typeof result.scores])).toBe(true)
      expect(Math.abs(result.scores[label as keyof typeof result.scores])).toBeLessThanOrEqual(1)
    }

    // `errorMargin` is the error label minus the best routine label; recomputing
    // it is what makes the reported number a measurement rather than a copy.
    const routineBest = Math.max(
      ...labels.filter(label => label !== 'terminal_error').map(label => result.scores[label as keyof typeof result.scores]),
    )
    expect(result.errorMargin).toBeCloseTo(result.scores.terminal_error - routineBest, 6)
    expect(labels).toContain(result.topLabel)
  })

  it('moves the rolling centroid toward the frames it has seen', () => {
    // The worker compares each frame against the centroid of recent ones; if the
    // centroid did not track the scene, every frame would look novel.
    const centroid = centroidOf([subject, shifted])

    expect(calculateCosineSimilarity(centroid, subject)).toBeGreaterThan(
      calculateCosineSimilarity(centroid, other),
    )
  })
})
