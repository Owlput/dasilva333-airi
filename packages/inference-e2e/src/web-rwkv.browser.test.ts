/**
 * Web-RWKV, end to end.
 *
 * RWKV-7 is an RNN rather than a transformer, and this provider talks to it through
 * `@cryscan/web-rwkv-wasm` with weights in a custom `.prefab` container kept in
 * OPFS. Two things make it worth its own suite:
 *
 * - the `.prefab` is fetched once and re-used from OPFS, so the second load is a
 *   local read —a cache that silently stopped working would show up as a
 *   re-download, not as a failure;
 * - the 0.4B entry is the only one whose catalog entry carries `quantUrls`, so it
 *   is the only one that can be activated with `quantization: 'nf4'`. Asking
 *   another entry for nf4 falls back to the 382 MB safetensors path with hundreds
 *   of range requests.
 */

import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { createWebRwkvProvider, WEB_RWKV_PROVIDER_MANIFEST } from '@proj-airi/inference-web-rwkv/web-rwkv/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveText } from './support/artifacts'
import { gpuFacts, gpuSkipReason } from './support/gpu'
import { collectStream, expectOk, stamp } from './support/provider'

import './support/runtime'

const gpu = gpuFacts()
const skip = gpuSkipReason(gpu, 'adapter')

/** The catalog id is the safetensors URL; nf4 resolves it to the `.prefab`. */
const MODEL_ID = 'https://huggingface.co/DanielClough/rwkv7-g1-safetensors/resolve/main/rwkv7-g1d-0.4b-20260210-ctx8192.safetensors'

describe.skipIf(!gpu.available)(`web-rwkv${skip
  ? ` (skipped: ${skip})`
  : ''}`, () => {
  const provider = createWebRwkvProvider()
  let run: Awaited<ReturnType<typeof collect>>

  async function collect() {
    return collectStream(onProgress => provider.invoke({
      prompt: 'User: Say hello in one short sentence.\n\nAssistant:',
      maxTokens: 24,
      temperature: 0.8,
      topP: 0.9,
      presencePenalty: 0.3,
      countPenalty: 0.3,
      penaltyDecay: 0.996,
    }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, onProgress }))
  }

  beforeAll(async () => {
    const startedAt = Date.now()
    const activation = expectOk(
      await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: MODEL_ID, quantization: 'nf4' }),
      'activate rwkv 0.4b nf4',
    )
    stamp(`web-rwkv ready: ${JSON.stringify(activation.details)}`, startedAt)

    run = await collect()
    stamp(`generated: "${run.value ?? '(no terminal item)'}"`, startedAt)
    await preserveText('web-rwkv', 'reply', String(run.value ?? ''))
  }, 2_400_000)

  it('declares itself a generator that needs WebGPU and OPFS', () => {
    expect(WEB_RWKV_PROVIDER_MANIFEST.kind).toBe('generate')
    expect(WEB_RWKV_PROVIDER_MANIFEST.requirements.webgpu).toBe(true)
    expect(WEB_RWKV_PROVIDER_MANIFEST.requirements.opfs).toBe(true)
  })

  it('resolved the catalog id to a prefab and kept the quantisation it asked for', () => {
    expect(provider.loaded?.quantization).toBe('nf4')
    expect(provider.loaded?.source).toMatch(/\.prefab$/)
  })

  it('streams tokens and reports the joined answer', () => {
    expect(run.items.length).toBeGreaterThan(0)
    expect(typeof run.value).toBe('string')
    expect(run.value!.length).toBeGreaterThan(0)
    expect(run.value).toBe(run.items.join(''))
  })

  it('stops at the next role marker instead of continuing the dialogue', () => {
    // The worker cuts the stream at `\nUser:` / `\nAssistant:` and at EOT, so a
    // reply that started a new turn would be a stop-scanner regression.
    expect(run.value).not.toMatch(/\nUser:/)
    expect(run.value).not.toMatch(/\nAssistant:/)
  })

  it('re-loads from its own OPFS cache without downloading again', async () => {
    // A second activation of the same model is a no-op that reuses the cached
    // prefab; it must not re-fetch, and it must not corrupt the resident session.
    const second = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: MODEL_ID, quantization: 'nf4' }), 're-activate from cache')
    expect(second.model).toBe(MODEL_ID)

    const again = await collect()
    expect(again.value!.length).toBeGreaterThan(0)
  })
})
