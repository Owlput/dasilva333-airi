/**
 * Laya's decision maths, on `onnxruntime-node`.
 *
 * The browser suite drives the provider client, which means a worker, a GPU gate and
 * an Eventa round trip sit between the test and the model. This suite drives
 * `laya/model.ts` — the module the shipping worker calls for its session, its
 * tokenizer and its forward pass — so the 414 MB int8 checkpoint is the thing
 * under test rather than the plumbing around it.
 *
 * What only the browser can prove stays there: worker lifecycle, the GPU slot, the
 * cache-refusal fallback and the activation report. What this half pins is what the
 * provider actually computes: one answer from the criteria it was given, a
 * distribution over those criteria, and a confidence derived from that
 * distribution rather than copied next to it.
 */

import { decideWithLayaModel, loadLayaModel } from '@proj-airi/inference-onnxruntime/laya/model'
import { beforeAll, describe, expect, it } from 'vitest'

const STATE = { screen: 'chat', lastUserMessage: 'what time is it' }
const CRITERIA = ['question', 'greeting', 'command']

let decision: Awaited<ReturnType<typeof decideWithLayaModel>>

beforeAll(async () => {
  const startedAt = Date.now()

  // `wasm` is the runtime's own word for "the host's portable provider"; on this
  // host that is the CPU, so the same request that a browser answers with WASM is
  // answered here by `onnxruntime-node`.
  const model = await loadLayaModel({ precision: 'int8', backend: 'wasm' })
  console.info(`[inference-e2e] laya ready: int8 on ${model.backend} (${((Date.now() - startedAt) / 1000).toFixed(2)}s)`)

  decision = await decideWithLayaModel(model, {
    state: STATE,
    questions: {
      intent: {
        type: 'choice',
        instructions: 'Classify the intent of the last user message.',
        criteria: CRITERIA,
      },
    },
  })

  console.info(`[inference-e2e] decision: ${JSON.stringify(decision.answers.intent)} (${decision.latency_ms} ms, ${decision.usage.input_tokens} tokens)`)
}, 1_800_000)

describe('laya int8 on onnxruntime-node', () => {
  it('answers the question it was asked, from the criteria it was given', () => {
    const answer = decision.answers.intent

    expect(answer.type).toBe('choice')
    expect(CRITERIA).toContain(answer.choice)
  })

  it('reports a probability per criterion, and they sum to one', () => {
    const probabilities = decision.answers.intent.probabilities ?? {}

    expect(Object.keys(probabilities).sort()).toEqual([...CRITERIA].sort())

    const total = Object.values(probabilities).reduce((sum, value) => sum + value, 0)
    expect(total).toBeGreaterThan(0.98)
    expect(total).toBeLessThan(1.02)
  })

  it('reports the entropy-based confidence, recomputed from the distribution', () => {
    const answer = decision.answers.intent
    const probabilities = Object.values(answer.probabilities ?? {})

    // `1 - H(p) / log(k)`: how far the distribution is from uniform, not the
    // winner's probability. Recomputing it is what makes this an assertion about
    // the report rather than about a number stored next to it.
    const entropy = -probabilities.reduce((sum, p) => sum + p * Math.log(Math.max(p, 1e-12)), 0)

    expect(answer.confidence).toBeCloseTo(1 - entropy / Math.log(probabilities.length), 2)
  })

  it('tokenises the prompt and times the pass', () => {
    expect(decision.usage.input_tokens).toBeGreaterThan(0)
    expect(decision.latency_ms).toBeGreaterThan(0)
    // No WebGPU on this host, so the model id must not claim one.
    expect(decision.model).toBe('laya-int8')
  })
})
