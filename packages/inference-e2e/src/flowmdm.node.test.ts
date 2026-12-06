/**
 * FlowMDM text-to-motion, on `onnxruntime-node`.
 *
 * The browser suite is the weakest in the package by construction: the worker's
 * fallback path returns correctly-shaped noise when the session fails, so the
 * only honest assertion there is the worker's own "session initialized with
 * WebGPU/WASM" log line. This suite can do better, because the model stage here
 * is a module the worker also calls — no worker, no log to trust:
 *
 * - the session is built through the host's runtime seam and asserted non-null,
 * - the loop runs exactly the step count it was asked for,
 * - and the artifact is checked for the properties a broken model cannot fake:
 *   finite features of the documented width that are not a constant.
 *
 * The weights come from `model-cache/` through the seamer's fetcher, so a warm run
 * touches the network zero times — the same tree, and the same URL, the browser
 * lane fills.
 */

import type { DdimEvent, DdimResult } from '@proj-airi/inference-onnxruntime/flowmdm/ddimSolver'

import { getClipEmbedding } from '@proj-airi/inference-onnxruntime/flowmdm/clipEncoder'
import { getDenoisingSession, runDdimLoop } from '@proj-airi/inference-onnxruntime/flowmdm/ddimSolver'
import { beforeAll, describe, expect, it } from 'vitest'

const PROMPT = 'a person waves hello and then walks forward.'
/** The worker's default frame count, and the width HumanML3D features have. */
const SEQ_LEN = 60
const FEATURE_WIDTH = 263
/** The step count this suite asks the loop for; the loop no longer picks it. */
const NUM_STEPS = 50
/** The zero baseline `getClipEmbedding` falls back to when its tower is missing. */
const FALLBACK_VALUE = 0.1

let embedding: Float32Array
let session: Awaited<ReturnType<typeof getDenoisingSession>>
const progress: DdimEvent[] = []
let result: DdimResult | null = null

function stamp(message: string, startedAt: number): void {
  console.info(`[inference-e2e] ${message} (${((Date.now() - startedAt) / 1000).toFixed(2)}s)`)
}

beforeAll(async () => {
  const startedAt = Date.now()

  embedding = await getClipEmbedding(PROMPT, message => console.info(`[flowmdm] ${message}`))
  stamp(`clip embedding ready (${embedding.length} dims)`, startedAt)

  session = await getDenoisingSession(message => console.info(`[flowmdm] ${message}`))
  stamp(`denoiser session ${session ? 'ready' : 'FAILED'}`, startedAt)

  for await (const event of runDdimLoop(session, embedding, SEQ_LEN, NUM_STEPS)) {
    if (event.type === 'progress')
      progress.push(event)
    else
      result = event
  }

  stamp(`loop finished: ${progress.length} steps, ${result ? (result as DdimResult).features.length : 0} features`, startedAt)
}, 1_800_000)

describe('flowmdm on onnxruntime-node', () => {
  it('builds a real session instead of the fallback the worker tolerates', () => {
    // `getDenoisingSession` catches every failure and returns `null`, and the loop
    // then returns initial noise. A suite that only checked `features.length`
    // would pass against a broken model — this is the assertion that would not.
    expect(session).not.toBeNull()
  })

  it('encodes the prompt with the CLIP tower rather than the zero baseline', () => {
    expect(embedding).toHaveLength(512)
    // `getClipEmbedding` swallows a load failure and answers a constant 0.1
    // vector; a real text embedding is not that.
    expect([...embedding].some(value => Math.abs(value - FALLBACK_VALUE) > 1e-6)).toBe(true)
  })

  it('runs every denoising step, in order, on the loop\'s own timestep schedule', () => {
    expect(progress).toHaveLength(NUM_STEPS)

    // `step` is a one-based counter (1…numSteps), not an index.
    const steps = progress.map(event => (event as { step: number }).step)
    expect(steps).toEqual(Array.from({ length: NUM_STEPS }, (_, index) => index + 1))

    // The schedule is linear from 999 down to 0; a loop that stopped early or
    // reused a timestep would show up here. No event carries the total: the caller
    // supplied it, so the worker has nothing to report but the position.
    expect(progress[0]).toMatchObject({ type: 'progress', timestep: 999 })
    expect(progress.at(-1)).toMatchObject({ type: 'progress', timestep: 0 })
    expect(progress[0]).not.toHaveProperty('total')
  })

  it('returns finite HumanML3D features of the documented width, and not a constant', () => {
    expect(result).not.toBeNull()

    const { features } = result as DdimResult
    expect(features).toBeInstanceOf(Float32Array)
    expect(features.length).toBe(SEQ_LEN * FEATURE_WIDTH)

    let min = Number.POSITIVE_INFINITY
    let max = Number.NEGATIVE_INFINITY
    for (const value of features) {
      expect(Number.isFinite(value)).toBe(true)
      min = Math.min(min, value)
      max = Math.max(max, value)
    }

    // The failure mode this catches cheaply: a zeroed or NaN buffer.
    expect(max - min).toBeGreaterThan(0)
  })
})
