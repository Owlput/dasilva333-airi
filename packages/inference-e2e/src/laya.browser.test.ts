/**
 * Laya, end to end: an LLM whose entire output is a choice.
 *
 * NOT RUN TODAY, and unlike the other skipped suites this one is limited by the
 * harness*, not by the engine. Laya keeps its 414 MB ONNX file in one Cache
 * Storage entry, and Playwright's browser profile cannot store an entry that
 * large. Measured, in this environment:
 *
 *   entry    ephemeral profile (what vitest gives us)   persistent profile
 *   128 MB   ok                                         ok
 *   200 MB   ok                                         ok
 *   414 MB   "Unexpected internal error"                ok
 *
 * The origin quota is not the constraint (it reports ~2.8 GB with
 * `--unlimited-storage`), so this is a property of the throwaway profile. Laya
 * reads `cache.match` first and only downloads into the cache when it misses, so
 * the engine itself is fine —it is the harness that cannot give it a cache.
 * Un-blocking it needs a provider that launches a persistent context; the suite
 * below is written and ready for that.
 *
 * What it is written to prove: the `decide` kind returns a member of the
 * documented set —the answer is one of the criteria the caller offered, the
 * probabilities cover exactly those criteria, and `confidence` is the probability
 * of the choice rather than a number the model invented.
 */

import type { LayaDecision, LayaEngine } from '@proj-airi/inference-onnxruntime/laya/client'

import { getLayaEngine, LAYA_ENGINE_MANIFEST, LAYA_INT8_MODEL } from '@proj-airi/inference-onnxruntime/laya/client'
import { LAYA_CACHE_NAME } from '@proj-airi/inference-sdk/cache-utils'
import { beforeAll, describe, expect, it } from 'vitest'

import { expectOk, stamp } from './support/engine'

import './support/runtime'

const CRITERIA = ['question', 'greeting', 'command']

/** The exact cache entry the worker looks for, keyed the way it keys it. */
const MODEL_URL = 'https://huggingface.co/tozp/laya-onnx/resolve/main/model_int8.onnx'

let laya: LayaEngine
let decision: LayaDecision

describe.skip('laya int8 (blocked by the ephemeral browser profile: 414 MB Cache entry)', () => {
  beforeAll(async () => {
    const startedAt = Date.now()
    laya = await getLayaEngine()

    // The worker's own download path is what fails, so the cache is pre-seeded
    // from a streamed response. That does not help under an ephemeral profile
    // either (measured), which is why the suite is skipped rather than adapted.
    const cache = await caches.open(LAYA_CACHE_NAME)
    if (!await cache.match(MODEL_URL)) {
      const response = await fetch(MODEL_URL)
      if (!response.ok)
        throw new Error(`could not seed the laya cache: HTTP ${response.status}`)
      await cache.put(MODEL_URL, response)
      stamp('seeded laya-cache from a streamed response', startedAt)
    }

    const activation = expectOk(await laya.activate!({ model: LAYA_INT8_MODEL }), 'activate laya int8')
    stamp(`laya ready: ${JSON.stringify(activation.details)}`, startedAt)

    decision = expectOk(await laya.decide({
      state: { screen: 'chat', lastUserMessage: 'what time is it' },
      questions: {
        intent: {
          type: 'choice',
          instructions: 'Classify the intent of the last user message.',
          criteria: CRITERIA,
        },
      },
    }), 'classify the user turn')
    stamp(`decision: ${JSON.stringify(decision.answers.intent)}`, startedAt)
  }, 1_800_000)

  it('declares itself a decider of labels', () => {
    expect(LAYA_ENGINE_MANIFEST.kind).toBe('decide')
    expect(LAYA_ENGINE_MANIFEST.writes).toBe('label')
  })

  it('answers the question it was asked, from the criteria it was given', () => {
    const answer = decision.answers.intent
    expect(answer.type).toBe('choice')
    expect(CRITERIA).toContain(answer.choice)
  })

  it('reports a probability per criterion, summing to one', () => {
    const answer = decision.answers.intent
    const probabilities = answer.probabilities ?? {}
    expect(Object.keys(probabilities).sort()).toEqual([...CRITERIA].sort())

    const total = Object.values(probabilities).reduce((sum, value) => sum + value, 0)
    expect(total).toBeGreaterThan(0.98)
    expect(total).toBeLessThan(1.02)
  })

  it('reports a confidence in [0, 1] that matches its own probability', () => {
    const answer = decision.answers.intent
    expect(answer.confidence).toBeGreaterThanOrEqual(0)
    expect(answer.confidence).toBeLessThanOrEqual(1)
    // `confidence` is the probability of the chosen criterion, not a separate
    // number the model made up.
    expect(answer.confidence).toBeCloseTo(answer.probabilities![answer.choice!], 5)
  })

  it('tokenised the prompt and reported how long it took', () => {
    expect(decision.usage?.input_tokens ?? 0).toBeGreaterThan(0)
    expect(typeof decision.latency_ms).toBe('number')
    expect(decision.latency_ms!).toBeGreaterThan(0)
  })
})
