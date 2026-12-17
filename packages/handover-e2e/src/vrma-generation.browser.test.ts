/**
 * The VRMA generation chain, in a real browser, after the family moved home.
 *
 * Two doors are exercised directly — the same specifiers the host's generation
 * surfaces (desktop tool, rehearsal, FlowMDM playground) import dynamically:
 * - `@proj-airi/model-driver-vrm/vrma`: builder + schema (compile → rig),
 * - `@proj-airi/model-driver-vrm/motion`: the generation loop, which speaks
 *   only `@proj-airi/inference-sdk` contracts (provider registry,
 *   plugin-service bag) — the LLM/FlowMDM orchestration the app used to own.
 *
 * The driver package is isolated: it knows nothing of AIRI-side stores, and so
 * neither does this suite. Calling the doors is also the point: it proves the
 * production specifier graph resolves in a real page — the driver's SDK imports
 * included, which is what the vite aliases and workspaceIds must keep true.
 * Nothing from `@proj-airi/stage-ui` is imported here on purpose: the store
 * seam stays a compile-time fact (typecheck + the stage-web build proves the
 * doors land in lazy chunks), and the runtime law this file owns is that the
 * doors resolve, generate, compile, and drive a real rig.
 *
 * The other half of the law — three.js must never return to stage-web's static
 * graph via a root Tres registration or a stage-ui VRMA re-export — is textual
 * and lives in `scripts/architecture-guards/legacy-patterns.json`
 * (`root-tres-registration`, `stage-ui-vrma-import`).
 */
import type { VRMAMotionSpec } from '@proj-airi/model-driver-vrm/vrma'

import { describe, expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'

import * as v from 'valibot'

/**
 * A wave, authored the way the moved system prompt teaches the LLM to author it.
 */
const WAVE_SPEC: VRMAMotionSpec = {
  name: 'e2e_wave',
  duration: 1.2,
  loop: false,
  tracks: {
    rightUpperArm: [
      {
        t: 0,
        r: [0, 0, -50],
      },
      {
        t: 1.2,
        r: [0, 0, -62],
      },
    ],
    rightLowerArm: [
      {
        t: 0,
        r: [0, 0, -40],
      },
      {
        t: 0.3,
        r: [0, 0, -60],
      },
      {
        t: 0.6,
        r: [0, 0, -40],
      },
      {
        t: 0.9,
        r: [0, 0, -60],
      },
      {
        t: 1.2,
        r: [0, 0, -45],
      },
    ],
    head: [
      {
        t: 0,
        r: [0, 0, 4],
      },
      {
        t: 1.2,
        r: [0, 0, -4],
      },
    ],
  },
  hips: [
    {
      t: 0,
      p: [0, 0, 0],
    },
    {
      t: 1.2,
      p: [0, 0.02, 0],
    },
  ],
  expressions: {
    happy: [
      { t: 0, w: 0 },
      { t: 0.2, w: 0.8 },
      { t: 1.2, w: 0.8 },
    ],
    blink: [
      { t: 0.5, w: 0 },
      { t: 0.55, w: 1 },
      { t: 0.65, w: 0 },
    ],
  },
}

function glbJson(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
  const jsonLength = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
  return { magic, json }
}

describe('the VRMA door, called directly as the host\'s generation surfaces do', () => {
  it('resolves over the production specifier and the schema, prompt and compiler agree', async () => {
    const { buildVRMA, VRMA_SYSTEM_PROMPT, VRMAMotionSpecSchema } = await import('@proj-airi/model-driver-vrm/vrma')

    // The triple is self-consistent after the move: the schema accepts the spec,
    // the prompt publishes the skeleton the builder actually writes tracks for.
    expect(v.safeParse(VRMAMotionSpecSchema, WAVE_SPEC).success).toBe(true)
    expect(VRMA_SYSTEM_PROMPT).toContain('rightUpperArm')
    expect(VRMA_SYSTEM_PROMPT).toContain('expressions')

    const bytes = new Uint8Array(buildVRMA(WAVE_SPEC))
    const { magic, json } = glbJson(bytes)
    expect(magic).toBe('glTF')
    expect(json.asset.version).toBe('2.0')
    expect(json.extensionsUsed).toEqual(['VRMC_vrm_animation'])
    // Every rotation track becomes a channel; the compiler also folds its own
    // shoulder-follow and finger-curl defaults into the track set.
    expect(json.animations[0].channels.length).toBeGreaterThan(Object.keys(WAVE_SPEC.tracks).length)
    expect(json.extensions.VRMC_vrm_animation.humanoid.humanBones.rightUpperArm).toBeDefined()
    expect(bytes.byteLength).toBeGreaterThan(1000)
  })

  it('compiles finger rest pose even from a track-less spec', async () => {
    const { buildVRMA } = await import('@proj-airi/model-driver-vrm/vrma')

    // NOTICE: a body-track-less spec does not throw: the builder folds rest-pose
    // curls into all 24 finger bones unconditionally (vrma-builder.ts:122-133),
    // so the zero-channel guard at :217 is unreachable while that injection runs.
    // The channel list counts key frames, not motion deltas — constant tracks
    // still compile. Pinning this so a later "fix" to either is a visible choice.
    const restOnly = new Uint8Array(buildVRMA({
      ...WAVE_SPEC,
      tracks: {},
      hips: [],
      expressions: {},
    }))
    const { magic, json } = glbJson(restOnly)
    expect(magic).toBe('glTF')
    expect(json.animations[0].channels.length).toBe(24)
  })
})

describe('motion generation behind the ./motion door (SDK contracts only, no app code)', () => {
  it('generateFlowmdmMotion resolves the engine from the SDK registry and exports through the plugin-service bag', async () => {
    const { generateFlowmdmMotion } = await import('@proj-airi/model-driver-vrm/motion')
    const { buildVRMA } = await import('@proj-airi/model-driver-vrm/vrma')
    const {
      INFERENCE_PROVIDER_CONTRACT_VERSION,
      registerProvider,
      resetProviderRegistry,
    } = await import('@proj-airi/inference-sdk/provider-contract')
    const {
      resetProviderPluginServices,
      setProviderPluginService,
    } = await import('@proj-airi/inference-sdk/provider-plugin')

    let seenInput: Record<string, unknown> | undefined
    try {
      registerProvider({
        manifest: {
          id: 'flowmdm',
          kind: 'generate',
          name: 'FlowMDM (e2e stub)',
          providerVersion: '0.0.0',
          contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
          reads: ['text'],
          writes: 'motion',
          shape: 'unary',
          residency: 'perCall',
          determinism: 'sampled',
          statefulness: 'stateless',
          requirements: {},
        },
        load: () => ({
          manifest: { id: 'flowmdm' },
          invoke: (input: Record<string, unknown>, options?: { onProgress?: (p: { percent: number, message?: string }) => void }) => {
            seenInput = input
            options?.onProgress?.({ percent: 30, message: 'warmup' })
            return (async function* () {
              yield {
                value: {
                  features: new Float32Array(270),
                  seqLen: input.seqLen as number,
                },
                done: true,
              }
            })()
          },
        }) as never,
      })
      // The real pipeline's exporter (inference-onnxruntime) retargets HumanML3D
      // features; the stub stands in with a genuine VRMA — the door only ever
      // sees `exportMotionToVRMA(features, seqLen, log)`, wherever it comes from.
      setProviderPluginService('exportMotionToVRMA', () => new Uint8Array(buildVRMA(WAVE_SPEC)))

      const progress: string[] = []
      const motion = await generateFlowmdmMotion('Wave Hello', {
        seqLen: 30,
        onProgress: p => progress.push(`${p.percent}`),
      })

      expect(seenInput).toMatchObject({ prompt: 'Wave Hello', seqLen: 30, numSteps: 50 })
      expect(progress).toContain('30')
      expect(motion.name).toBe('wave_hello')
      expect(glbJson(motion.buffer).magic).toBe('glTF')
    }
    finally {
      resetProviderRegistry()
      resetProviderPluginServices()
    }
  })
  it('generateProceduralMotion resolves its text engine from the SDK registry and retries on one transcript', async () => {
    const { generateProceduralMotion } = await import('@proj-airi/model-driver-vrm/motion')
    const {
      INFERENCE_PROVIDER_CONTRACT_VERSION,
      registerProvider,
      resetProviderRegistry,
    } = await import('@proj-airi/inference-sdk/provider-contract')

    const seen: Array<{ modelId: string, messages: unknown[] }> = []
    try {
      registerProvider({
        manifest: {
          id: 'web-llm',
          kind: 'generate',
          name: 'WebLLM (e2e stub)',
          providerVersion: '0.0.0',
          contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
          reads: ['text'],
          writes: 'text',
          shape: 'streaming',
          residency: 'resident',
          determinism: 'sampled',
          statefulness: 'stateless',
          requirements: { webgpu: true },
        },
        load: () => ({
          manifest: { id: 'web-llm' },
          loaded: { model: 'StubLM-135M' },
          invoke: (input: { modelId: string, messages: Array<{ content: string }> }) => {
            seen.push(structuredClone(input))
            // First answer fails validation; the retry must arrive with the
            // correction appended to the same transcript, not a fresh one.
            const text = seen.length === 1
              ? 'I am sorry, I cannot produce JSON right now.'
              : JSON.stringify(WAVE_SPEC)
            return (async function* () {
              // The real fromText convention: deltas, then the done item whole.
              yield {
                value: text.slice(0, 5),
                done: false,
              }
              yield {
                value: text,
                done: true,
              }
            })()
          },
        }) as never,
      })

      const logs: string[] = []
      const motion = await generateProceduralMotion('wave at a friend', {
        onLog: m => logs.push(m),
      })

      expect(seen).toHaveLength(2)
      expect(seen[0].modelId).toBe('StubLM-135M')
      expect(seen[0].messages).toHaveLength(2)
      expect(seen[1].messages.length).toBeGreaterThan(2)
      expect(logs.some(l => l.includes('attempt 2/3'))).toBe(true)
      expect(motion.name).toBe('e2e_wave')
      // glTF bytes out, exactly as the seam hands them to addVrma / download.
      expect(glbJson(motion.buffer).magic).toBe('glTF')
    }
    finally {
      resetProviderRegistry()
    }
  })
})

describe('a generated VRMA drives a real VRoid rig (the moved chain, end to end)', () => {
  it('compiles at runtime, binds through the driver view loader, and plays to its end', async () => {
    const { VRMView } = await import('../../model-driver-vrm/src/vrm/view')
    const fixtures = await commands.getFixtures()
    const response = await fetch(`${fixtures.baseUrl}/vrm/AvatarSample_B.vrm`)
    expect(response.ok).toBe(true)

    const element = document.createElement('div')
    element.style.cssText = 'position: fixed; width: 480px; height: 640px; left: 0; top: 0;'
    document.body.append(element)
    const view = new VRMView(element)
    try {
      const loaded = await view.load(new Uint8Array(await response.arrayBuffer()))
      expect(`${loaded.ok}:${loaded.message ?? ''}`).toBe('true:')

      const { buildVRMA } = await import('@proj-airi/model-driver-vrm/vrma')
      const compiled = new Uint8Array(buildVRMA(WAVE_SPEC))

      // addVrma runs the driver's own createLoader + createVRMAnimationClip —
      // the exact call create-renderer.ts makes with stored VRMA records after
      // a model load. A false answer means the compiled file would not survive
      // the shipping playback path (bone-name drift is the historical failure).
      expect(await view.addVrma('e2e_wave', compiled)).toBe(true)

      const bone = view.vrm?.humanoid.getNormalizedBoneNode('rightUpperArm')
      expect(bone, 'the sample rig carries the VRM 1.0 bone the spec names').toBeTruthy()
      const before = bone!.quaternion.clone()

      // The view's own rAF loop advances the mixer; playMotion only answers
      // `true` when the LoopOnce action actually ran out — a clip that bound
      // nothing would still "finish", which is why the bone has to move too.
      const finished = view.playMotion('e2e_wave', false)
      await vi.waitFor(() => expect(bone!.quaternion.angleTo(before)).toBeGreaterThan(0.1), { timeout: 10_000 })
      expect(await finished).toBe(true)
    }
    finally {
      view.dispose()
      element.remove()
    }
  })
})
