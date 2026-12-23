/**
 * FlowMDM text-to-motion, end to end.
 *
 * The only provider built on `@proj-airi/worker-sdk` rather than `GpuWorkerHost`,
 * and the only one whose artifact is animation: denoising steps that turn a
 * prompt into HumanML3D features, which `vrmaExporter` turns into a VRMA clip on
 * the main thread.
 *
 * It is also the provider that can lie most convincingly. `getDenoisingSession`
 * catches every failure, logs `[WARN]`, and returns `null`; the loop then skips
 * the model and returns the initial noise, which has exactly the right shape. A
 * test that only checks `features.length` would pass against a broken model. The
 * assertion that catches it is the worker's own log line —"ONNX Inference
 * Session initialized with WebGPU." or "with WASM." —which it only emits after a
 * real session exists, plus the absence of any `[WARN]`.
 */

import { getFlowMdmProvider } from '@proj-airi/inference-onnxruntime/flowmdm'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveJson } from './support/artifacts'
import { collectStream, stamp } from './support/provider'

const flowmdm = getFlowMdmProvider()

/** HumanML3D features are 263-wide, which is the only structural guarantee. */
const FEATURE_WIDTH = 263
const SEQ_LEN = 60
/** The tuned schedule; the request carries it because it is a caller's choice. */
const NUM_STEPS = 50

let run: Awaited<ReturnType<typeof collect>> | undefined

async function collect() {
  return collectStream(onProgress => flowmdm.invoke({
    prompt: 'a person waves hello and then walks forward.',
    seqLen: SEQ_LEN,
    numSteps: NUM_STEPS,
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, onProgress }))
}

beforeAll(async () => {
  const startedAt = Date.now()
  run = await collect()
  stamp(`motion generated: ${run.value
    ? `${run.value.features.length} features`
    : 'no terminal item'}`, startedAt)
  if (run.value) {
    await preserveJson('flowmdm', 'motion-features', {
      prompt: 'a person waves hello and then walks forward.',
      seqLen: run.value.seqLen,
      featureWidth: FEATURE_WIDTH,
      // Row-major `seqLen x 263`, as the worker returned it: a reader can diff a
      // regression in the model without a tensor library.
      features: Array.from(run.value.features),
    })
  }
}, 1_800_000)

describe('flowmdm', () => {
  it('has no activation step: the first generate builds the session', () => {
    // `activate` is optional in the contract and this provider deliberately omits it.
    expect(flowmdm.activate).toBeUndefined()
  })

  it('streams one progress event per denoising step', () => {
    // 50 DDIM steps plus the worker's startup log lines.
    expect(run?.progressEvents).toBeGreaterThanOrEqual(52)
    expect(run?.progressMessages.filter(message => /^DDIM step \d+\/50$/.test(message)).length).toBe(50)
  })

  it('proves the ONNX session really loaded', () => {
    // The worker logs this only after `InferenceSession.create` resolved. Without
    // it the loop still returns noise of the right shape, so this is the one
    // assertion that separates "ran the model" from "ran the fallback".
    const loaded = run?.progressMessages.some(message => /ONNX Inference Session initialized with (?:WebGPU|WASM)/.test(message))
    expect(loaded).toBe(true)

    // A `[WARN]` about the WebGPU provider is expected on a CPU run — the worker
    // prefers WebGPU and logs the fallback. A `[WARN]` about the *model* is not:
    // that is the silent-degradation path this suite exists to catch.
    const modelWarnings = run?.progressMessages.filter(message => message.includes('[WARN]') && /model load failed|CLIP/i.test(message))
    expect(modelWarnings).toEqual([])
  })

  it('returns motion features of the model\'s width for the length asked for', () => {
    const motion = run?.value
    expect(motion).toBeDefined()
    expect(motion!.features).toBeInstanceOf(Float32Array)
    expect(motion!.features.length).toBe(SEQ_LEN * FEATURE_WIDTH)
    expect(motion!.seqLen).toBe(SEQ_LEN)
  })

  it('produces finite values that are not all identical', () => {
    // A session that silently failed still returns noise, and noise is finite; a
    // buffer that was never written is zeros. Neither is a motion.
    const features = run!.value!.features
    expect(features.every(value => Number.isFinite(value))).toBe(true)

    const distinct = new Set(Array.from(features.slice(0, 4096)))
    expect(distinct.size).toBeGreaterThan(1000)
  })
})
