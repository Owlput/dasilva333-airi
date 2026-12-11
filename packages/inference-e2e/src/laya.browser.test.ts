/**
 * Laya end-to-end: `decide` returns a criterion from the documented set, probabilities
 * covering exactly that set, and `confidence` as its probability. Seeding the cache is
 * optional: Chromium rejects a 414 MB entry in Playwright's ephemeral profile.
 */

import type { LayaDecision, LayaProvider } from '@proj-airi/inference-onnxruntime/laya/client'

import { getLayaProvider, LAYA_INT8_MODEL, LAYA_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/laya/client'
import { LAYA_CACHE_NAME } from '@proj-airi/inference-onnxruntime/laya/store'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveJson } from './support/artifacts'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

const CRITERIA = ['question', 'greeting', 'command']

/** The exact cache entry the worker looks for, keyed the way it keys it. */
const MODEL_URL = 'https://huggingface.co/tozp/laya-onnx/resolve/main/model_int8.onnx'

let laya: LayaProvider
let decision: LayaDecision

describe('laya int8', () => {
  beforeAll(async () => {
    const startedAt = Date.now()
    laya = await getLayaProvider()

    // Seeding the cache is optional: this profile cannot hold a 414 MB entry, and the
    // worker falls back to the bytes it just downloaded.
    const cache = await caches.open(LAYA_CACHE_NAME)
    if (!await cache.match(MODEL_URL)) {
      const response = await fetch(MODEL_URL)
      if (!response.ok)
        throw new Error(`could not seed the laya cache: HTTP ${response.status}`)
      try {
        await cache.put(MODEL_URL, response)
        stamp('seeded laya-cache from a streamed response', startedAt)
      }
      catch (error) {
        stamp(`laya-cache refused the entry (${(error as Error).message}); the worker will stream it instead`, startedAt)
      }
    }

    const activation = expectOk(await laya.activate!({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: LAYA_INT8_MODEL }), 'activate laya int8')
    stamp(`laya ready: ${JSON.stringify(activation.details)}`, startedAt)

    decision = await settle(laya.invoke({
      state: { screen: 'chat', lastUserMessage: 'what time is it' },
      questions: {
        intent: {
          type: 'choice',
          instructions: 'Classify the intent of the last user message.',
          criteria: CRITERIA,
        },
      },
    }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
    stamp(`decision: ${JSON.stringify(decision.answers.intent)}`, startedAt)
    await preserveJson('laya', 'decision', {
      state: { screen: 'chat', lastUserMessage: 'what time is it' },
      criteria: CRITERIA,
      answer: decision.answers.intent,
      usage: decision.usage,
      latencyMs: decision.latency_ms,
    })
  }, 1_800_000)

  it('declares itself a decider of labels', () => {
    expect(LAYA_PROVIDER_MANIFEST.kind).toBe('decide')
    expect(LAYA_PROVIDER_MANIFEST.writes).toBe('label')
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

  it('reports a confidence derived from the whole distribution, not from the winner alone', () => {
    const answer = decision.answers.intent
    expect(answer.confidence).toBeGreaterThanOrEqual(0)
    expect(answer.confidence).toBeLessThanOrEqual(1)

    // `confidence` is `1 - H(p) / log(k)` (distance from uniform), not the winner's
    // probability; the app thresholds it at `>= 0.75` / `>= 0.85`. Recomputing from the
    // rounded probabilities asserts the reported value matches the distribution.
    const probabilities = Object.values(answer.probabilities ?? {})
    const entropy = -probabilities.reduce((sum, p) => sum + p * Math.log(Math.max(p, 1e-12)), 0)
    expect(answer.confidence).toBeCloseTo(1 - entropy / Math.log(probabilities.length), 2)
  })

  it('tokenised the prompt and reported how long it took', () => {
    expect(decision.usage?.input_tokens ?? 0).toBeGreaterThan(0)
    expect(typeof decision.latency_ms).toBe('number')
    expect(decision.latency_ms!).toBeGreaterThan(0)
  })
})
