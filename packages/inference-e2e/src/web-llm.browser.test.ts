/**
 * WebLLM, end to end —the one provider with no CPU path at all.
 *
 * It runs through MLC's own WebGPU runtime rather than ONNX, so its failure mode
 * without an adapter is loud rather than a silent fallback, and its weights are
 * cached in IndexedDB (MLC's own cache), not in Cache Storage.
 *
 * The model is chosen from what the adapter can actually compile: the q4f16
 * entries carry `enable f16` WGSL and need the `shader-f16` feature, which a
 * software adapter does not have. Neither id is a mock —both download real
 * weights.
 *
 * `createWebLlmProvider()` is used instead of the singleton on purpose: the
 * singleton goes through the BroadcastChannel leader election, which is the right
 * behaviour for an application with several windows and pure overhead for a test.
 */

import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { createWebLlmProvider, WEB_LLM_PROVIDER_MANIFEST } from '@proj-airi/inference-web-llm/web-llm/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveText } from './support/artifacts'
import { gpuFacts, gpuSkipReason } from './support/gpu'
import { collectStream, expectOk, stamp } from './support/provider'

import './support/runtime'

const gpu = gpuFacts()
const skip = gpuSkipReason(gpu, 'adapter')

/** fp16 weights need the feature; without it the fp32 variant is the cheap one. */
const MODEL_ID = gpu.shaderF16
  ? 'Qwen3.5-0.8B-q4f16_1-MLC'
  : 'Llama-3.2-1B-Instruct-q4f32_1-MLC'

describe.skipIf(!gpu.available)(`web-llm${skip
  ? ` (skipped: ${skip})`
  : ''}`, () => {
  const provider = createWebLlmProvider()
  let run: Awaited<ReturnType<typeof collect>>

  async function collect() {
    return collectStream(onProgress => provider.invoke({
      modelId: MODEL_ID,
      messages: [
        { role: 'user', content: 'Reply with exactly one word: ready' },
      ],
      maxTokens: 16,
      temperature: 0,
      topP: 1,
    }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, onProgress }))
  }

  beforeAll(async () => {
    const startedAt = Date.now()
    const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: MODEL_ID }), `activate ${MODEL_ID}`)
    stamp(`web-llm ready: ${JSON.stringify(activation.details)}`, startedAt)

    run = await collect()
    stamp(`generated: "${run.value ?? '(no terminal item)'}"`, startedAt)
    await preserveText('web-llm', 'reply', String(run.value ?? ''))
  }, 2_400_000)

  it('declares itself a generator of text', () => {
    expect(WEB_LLM_PROVIDER_MANIFEST.kind).toBe('generate')
    expect(WEB_LLM_PROVIDER_MANIFEST.reads).toContain('text')
    expect(WEB_LLM_PROVIDER_MANIFEST.requirements.webgpu).toBe(true)
  })

  it('streams the answer as deltas, then reports the joined result', () => {
    expect(run.items.length).toBeGreaterThan(0)
    expect(typeof run.value).toBe('string')
    expect(run.value!.length).toBeGreaterThan(0)

    // The terminal value is the concatenation of the deltas, not a second answer
    // generated separately.
    expect(run.value).toBe(run.items.join(''))
  })

  it('answers the prompt it was given', () => {
    // Greedy sampling at temperature 0 with a one-word instruction; the point is
    // that tokens came from the model, not that the wording is fixed.
    expect(run.value!.trim().length).toBeGreaterThan(0)
    expect(run.value).not.toMatch(/<\|[^|]*\|>/)
  })

  it('reports the resident model it loaded', () => {
    expect(provider.loaded?.model).toBe(MODEL_ID)
    expect(['ready', 'running']).toContain(provider.state)
  })
})
