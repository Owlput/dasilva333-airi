/**
 * The attention guard, end to end —a `decide` provider driven as a sequence.
 *
 * Its answer is one of four labels, and the interesting part is that the label is
 * chosen by a cascade: a perceptual hash short-circuit, then CLIP novelty, then
 * OCR, then a summary. A single frame can only ever produce `BASELINE`, so a
 * one-call test proves nothing about the cascade. This suite feeds the sequence
 * the cascade is built for and asserts what each stage contributes:
 *
 *   1. a first frame            -> BASELINE, with CLIP actually running
 *   2. the same bytes again     -> IGNORE, with stage 1 skipped entirely
 *   3. a changed frame with an error on it -> PROMOTE, with OCR hits and a summary
 *
 * Stage 2 is the one that catches a stub: `stageMs.stage1Ms === 0` is only
 * possible if the perceptual hash really did reject the frame before any model.
 */

import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { createAttentionGuardProvider } from '@proj-airi/inference-transformers/attention-guard/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveJson } from './support/artifacts'
import { subjectCanvas, textCanvas, toPngBytes } from './support/fixtures'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

interface Decision {
  decision: 'BASELINE' | 'IGNORE' | 'NOTE' | 'PROMOTE'
  stage0Delta: number
  novelty: number
  ocrErrorPatterns?: string[]
  ocrSnippet?: string | null
  interestKeywordHits?: number
  summary?: string
  stageMs?: { stage0Ms?: number, stage1Ms?: number, stage2Ms?: number, stage3Ms?: number }
}

const provider = createAttentionGuardProvider()

/** One size for every frame: the delta bbox requires same-dimension frames. */
const WIDTH = 1280
const HEIGHT = 720

let baseline: Decision
let repeated: Decision
let promoted: Decision

beforeAll(async () => {
  const startedAt = Date.now()
  const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, enableVlm: false }), 'activate the attention guard')
  stamp(`attention guard ready: ${JSON.stringify(activation.details)}`, startedAt)

  // A plain frame: nothing to read, nothing to compare against.
  const first = await toPngBytes(subjectCanvas(WIDTH, HEIGHT))
  baseline = await settle(provider.invoke({
    dataUrl: '',
    pngBytes: first.slice(0),
    width: WIDTH,
    height: HEIGHT,
    interestTags: [],
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

  // The same bytes, so stage 0 has nothing to report.
  repeated = await settle(provider.invoke({
    dataUrl: '',
    pngBytes: first.slice(0),
    width: WIDTH,
    height: HEIGHT,
    interestTags: [],
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

  // Something to read, and visibly different from the first frame. The frame size
  // has to match the previous one exactly: the delta bounding box is only computed
  // for same-dimension frames, and a size change silently skips OCR.
  const withError = await toPngBytes(textCanvas([
    'error: failed to load module',
    'please check the configuration',
  ], WIDTH, HEIGHT))
  promoted = await settle(provider.invoke({
    dataUrl: '',
    pngBytes: withError,
    width: WIDTH,
    height: HEIGHT,
    interestTags: [],
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

  stamp(`cascade: ${baseline.decision} -> ${repeated.decision} -> ${promoted.decision}`, startedAt)
  await preserveJson('attention-guard', 'cascade', { baseline, repeated, promoted })
}, 1_800_000)

describe('the attention guard cascade', () => {
  it('starts at BASELINE and runs CLIP to seed the novelty centroid', () => {
    expect(baseline.decision).toBe('BASELINE')
    // Stage 1 is the CLIP vision pass; it only exists if the model really ran.
    expect(baseline.stageMs?.stage1Ms ?? 0).toBeGreaterThan(0)
  })

  it('rejects an unchanged frame before any model runs', () => {
    expect(repeated.decision).toBe('IGNORE')
    expect(repeated.stage0Delta).toBe(0)
    // The cheap path: no CLIP, no OCR. A stub that always "decides" cannot
    // report zero here without skipping the work.
    expect(repeated.stageMs?.stage1Ms ?? 0).toBe(0)
    expect(repeated.stageMs?.stage2Ms ?? 0).toBe(0)
  })

  it('measures how different a changed frame is', () => {
    expect(promoted.decision).not.toBe('IGNORE')
    expect(promoted.stage0Delta).toBeGreaterThan(0)
    expect(promoted.novelty).toBeGreaterThanOrEqual(0)
  })

  it('reads the error out of the frame with OCR', () => {
    expect(promoted.ocrErrorPatterns?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  it('promotes the frame and summarises it', () => {
    expect(promoted.decision).toBe('PROMOTE')
    expect(promoted.summary ?? '').toMatch(/^\[Visual Event\]/)
  })

  it('reaches the OCR stage only on the frame that needed it', () => {
    // Stages are skippable and that is the point: the cheap path must stay cheap.
    expect(promoted.stageMs?.stage2Ms ?? 0).toBeGreaterThan(0)
  })
})
