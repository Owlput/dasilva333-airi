/**
 * Moondream2, end to end.
 *
 * NOT RUN TODAY, for the reason recorded in `blip.browser.test.ts`: the engine
 * hands its image to `RawImage.fromURL`, which returns a `RawImage` of 0x0 in this
 * build of `@huggingface/transformers` (the pixels arrive, the dimensions do not).
 * The defect is pinned in `src/capabilities.browser.test.ts`; when it is fixed,
 * remove the `skip` and this suite runs the 1.57 GB load it is written for.
 *
 * What it is written to prove, once it runs: a 1.6B vision-language model answers
 * a question about a picture, on whichever device the engine settled on —the
 * dtype mix means "loaded" is not the same as "what was asked for", so the device
 * comes from the activation report rather than from an assumption.
 */

import { createLocalMoondreamEngine, MOONDREAM_ENGINE_MANIFEST, MOONDREAM_MODEL_ID } from '@proj-airi/inference-transformers/moondream/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { collectGenerated, expectOk, stamp } from './support/engine'
import { subjectCanvas } from './support/fixtures'

import './support/runtime'

const engine = createLocalMoondreamEngine()

let run: Awaited<ReturnType<typeof collect>>
let device: unknown

async function collect() {
  return collectGenerated(engine.generate({
    imageUrl: subjectCanvas(512, 512).toDataURL('image/png'),
    prompt: 'What single object is in this image?',
  }))
}

describe.skip('moondream2 (blocked by RawImage.fromURL returning 0x0)', () => {
  beforeAll(async () => {
    const startedAt = Date.now()
    const activation = expectOk(await engine.activate({ model: MOONDREAM_MODEL_ID }), 'activate moondream2')
    device = activation.details?.device
    stamp(`moondream ready on ${String(device)}`, startedAt)

    run = await collect()
    stamp(`answer: "${run.value ?? JSON.stringify(run.error)}"`, startedAt)
  }, 3_600_000)

  it('declares itself a generator that reads an image and writes text', () => {
    expect(MOONDREAM_ENGINE_MANIFEST.kind).toBe('generate')
    expect(MOONDREAM_ENGINE_MANIFEST.reads).toContain('image')
    expect(MOONDREAM_ENGINE_MANIFEST.writes).toBe('text')
  })

  it('reports the device it actually settled on', () => {
    // A GPU run and a CPU run both load; which one happened is the engine's
    // answer, not the caller's assumption.
    expect(['webgpu', 'wasm']).toContain(device)
    expect(engine.loaded?.device).toBe(device)
  })

  it('answers in one terminal event, without deltas', () => {
    expect(run.error).toBeUndefined()
    expect(run.deltas).toHaveLength(0)
    expect(typeof run.value).toBe('string')
  })

  it('describes the picture rather than returning an empty string', () => {
    expect(run.value!.length).toBeGreaterThan(0)
    // The worker strips the model's prompt echo and end-of-text markers; what is
    // left has to be words.
    expect(run.value).toMatch(/[a-z]/i)
    expect(run.value).not.toMatch(/<\|endoftext\|>/)
  })
})
