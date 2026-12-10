/**
 * Moondream2, end to end.
 *
 * This suite did not run for a while because `RawImage.fromURL` returned a 0x0
 * image: `patches/@huggingface__transformers.patch` closed the `ImageBitmap`
 * before reading its width and height back, so the pixels arrived and the size did
 * not. The decode is fixed (asserted in `capabilities.browser.test.ts`), so this
 * now runs the 1.57 GB load it was written for. What it proves: a 1.6B
 * vision-language model answers a question about a picture, on whichever device
 * the provider settled on — the dtype mix means "loaded" is not the same as "what
 * was asked for", so the device comes from the activation report rather than from
 * an assumption.
 */

import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { createLocalMoondreamProvider, MOONDREAM_MODEL_ID, MOONDREAM_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/moondream/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveText } from './support/artifacts'
import { subjectCanvas } from './support/fixtures'
import { collectStream, expectOk, stamp } from './support/provider'

import './support/runtime'

const provider = createLocalMoondreamProvider()

let run: Awaited<ReturnType<typeof collect>>
let device: unknown

async function collect() {
  return collectStream(onProgress => provider.invoke({
    imageUrl: subjectCanvas(512, 512).toDataURL('image/png'),
    prompt: 'What single object is in this image?',
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, onProgress }))
}

describe('moondream2', () => {
  beforeAll(async () => {
    const startedAt = Date.now()
    const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: MOONDREAM_MODEL_ID }), 'activate moondream2')
    device = activation.details?.device
    stamp(`moondream ready on ${String(device)}`, startedAt)

    run = await collect()
    stamp(`answer: "${run.value ?? '(no terminal item)'}"`, startedAt)
    await preserveText('moondream', 'answer', String(run.value ?? ''))
  }, 3_600_000)

  it('declares itself a generator that reads an image and writes text', () => {
    expect(MOONDREAM_PROVIDER_MANIFEST.kind).toBe('generate')
    expect(MOONDREAM_PROVIDER_MANIFEST.reads).toContain('image')
    expect(MOONDREAM_PROVIDER_MANIFEST.writes).toBe('text')
  })

  it('reports the device it actually settled on', () => {
    // A GPU run and a CPU run both load; which one happened is the provider's
    // answer, not the caller's assumption.
    expect(['webgpu', 'wasm']).toContain(device)
    expect(provider.loaded?.device).toBe(device)
  })

  it('answers in one terminal item, without deltas', () => {
    expect(run.items).toHaveLength(0)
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
