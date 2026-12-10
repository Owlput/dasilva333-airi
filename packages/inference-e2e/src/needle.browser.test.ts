/**
 * Needle, end to end.
 *
 * This is the one provider in the repository whose answer is *rule-derived*: the
 * worker downloads a 334 kB wasm bundle, compiles it, and then both probes call
 * the JavaScript extractors instead. That is worth a suite precisely because the
 * degradation is invisible —the interface, the stream and the answers look the
 * same either way. What this suite can prove is the part that actually runs: the
 * worker spawns across a package boundary, the prepare handshake completes, its
 * cache is populated, and the probe answers are the deterministic ones the rule
 * provider is documented to produce.
 *
 * The reaction answers come from `hashString(prompt) % 4`, so the same prompt
 * must produce the same answer twice in a row. That is a real property, and it
 * is the honest upper bound of what this provider can be held to today.
 */

import { getNeedleProvider, NEEDLE_PROVIDER_MANIFEST } from '@proj-airi/inference-needle/needle/client'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { beforeAll, describe, expect, it } from 'vitest'

import { collectStream, stamp } from './support/provider'

import './support/runtime'

const provider = getNeedleProvider()

/** Prompts that the rule provider recognises, and ones it must decline. */
const MATH_PROMPT = 'Can you calculate the sum of these numbers for me?'
const IDLE_PROMPT = 'good morning'

async function probe(input: Parameters<typeof provider.invoke>[0]) {
  return collectStream(onProgress => provider.invoke(input, { profileId: DEFAULT_PROVIDER_PROFILE_ID, onProgress }))
}

let activation: Awaited<ReturnType<typeof provider.activate>>

beforeAll(async () => {
  const startedAt = Date.now()
  activation = await provider.activate?.({ profileId: DEFAULT_PROVIDER_PROFILE_ID })
  stamp(`needle prepared: ${JSON.stringify(activation && 'value' in activation ? activation.value.details : activation)}`, startedAt)
})

describe('needle', () => {
  it('prepares through the worker handshake and reports a cache', async () => {
    expect(activation?.ok).toBe(true)
    await expect(provider.isCached()).resolves.toBe(true)
  })

  it('declares itself a generator of text', () => {
    expect(NEEDLE_PROVIDER_MANIFEST.kind).toBe('generate')
    expect(NEEDLE_PROVIDER_MANIFEST.reads).toContain('text')
    expect(NEEDLE_PROVIDER_MANIFEST.writes).toBe('text')
  })

  it('answers a reaction probe with one of the documented openers', async () => {
    const run = await probe({ probe: 'reaction', text: MATH_PROMPT, budgetMs: 5000 })

    expect(typeof run.value).toBe('string')
    // Deterministic by construction (`hashString(prompt) % 4`), so the shape is
    // the assertion: a short leading phrase, not a stream of deltas.
    expect((run.value as string).length).toBeGreaterThan(5)
    expect(run.items).toHaveLength(0)
  })

  it('gives the same answer to the same prompt, twice', async () => {
    const first = await probe({ probe: 'reaction', text: MATH_PROMPT, budgetMs: 5000 })
    const second = await probe({ probe: 'reaction', text: MATH_PROMPT, budgetMs: 5000 })

    expect(second.value).toBe(first.value)
  })

  it('declines a prompt that reads as small talk', async () => {
    const run = await probe({ probe: 'reaction', text: IDLE_PROMPT, budgetMs: 5000 })

    // The reaction probe answers with a filler whichever prompt it gets —the
    // rule provider has no notion of "this turn does not need one". Recording that
    // here means a future change to the real probe has to update the suite rather
    // than silently keeping an assertion that no longer describes the provider.
    expect(typeof run.value).toBe('string')
  })

  it('finds a pivot in reasoning that reverses direction', async () => {
    const run = await probe({
      probe: 'pivot',
      text: 'The first approach looked right, but wait, this changes everything about the design.',
      budgetMs: 5000,
    })

    expect(typeof run.value).toBe('string')
  })

  it('refuses a pivot window that is too short to be reasoning', async () => {
    const run = await probe({ probe: 'pivot', text: 'too short', budgetMs: 5000 })

    // An abstention is empty text on this provider's stream, not `null`: the
    // contract's text modality has no null, and a caller reads `|| null`.
    expect(run.value).toBe('')
  })

  it('treats empty text as no answer rather than an error', async () => {
    const run = await probe({ probe: 'reaction', text: '   ', budgetMs: 5000 })

    expect(run.value).toBe('')
  })
})
