import type {
  ContractResult,
  ConvertManifest,
  InferenceProvider,
  PoseFrame,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
  ProviderStream,
} from '@proj-airi/inference-sdk/provider-contract'
import type { WorkerClient } from '@proj-airi/worker-sdk/client'

import type { MocapJob } from '../types'

import {
  DEFAULT_PROVIDER_PROFILE_ID,
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  InferenceContractError,
  toContractFailure,
} from '@proj-airi/inference-sdk/provider-contract'
import { createProviderContractClient } from '@proj-airi/inference-sdk/provider-host'

import { mediaPipeWorkerContract as contract } from './contract'
import { mergePoseFrames } from './merge'

export interface MediaPipePoseInput {
  image: ImageData
  /** Source-frame timestamp in milliseconds. */
  timestamp: number
  /** Omitted by a generic source-backed run: use every tracker. */
  jobs?: readonly MocapJob[]
}

export const MEDIAPIPE_MODEL_ID = 'mediapipe-tasks-vision'
const MEDIAPIPE_ACTIVATION_REPORT: ProviderActivationReport = {
  model: MEDIAPIPE_MODEL_ID,
  details: { backend: 'mediapipe', tasks: ['pose', 'hands', 'face'] },
}

/** One provider writes the only pose output: a frame-driven landmark stream. */
export const MEDIAPIPE_PROVIDER_MANIFEST: ConvertManifest = {
  id: 'mediapipe-pose',
  kind: 'convert',
  name: 'MediaPipe Pose',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['image'],
  writes: 'pose',
  shape: 'continuous',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'session',
  requirements: { wasm: true, worker: true },
}

export interface MediaPipePoseProvider extends InferenceProvider<'pose', MediaPipePoseInput, PoseFrame> {
  activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  /** Drop per-session history and reset MediaPipe's video tracker. */
  reset: () => Promise<void>
}

function createMediaPipePoseProvider(): MediaPipePoseProvider {
  let client: WorkerClient<typeof contract> | undefined
  let loaded = false
  const sessions = new Map<string, PoseFrame>()

  function getClient(): WorkerClient<typeof contract> {
    client ??= createProviderContractClient({
      contract,
      createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    })
    return client
  }

  async function load(options?: { signal?: AbortSignal }): Promise<void> {
    await getClient().load(undefined, { signal: options?.signal })
    loaded = true
    sessions.clear()
  }

  async function activate(
    options?: ProviderActivationOptions,
  ): Promise<ContractResult<ProviderActivationReport>> {
    if (loaded)
      return { ok: true, value: MEDIAPIPE_ACTIVATION_REPORT }

    try {
      await load({ signal: options?.signal })
      return { ok: true, value: MEDIAPIPE_ACTIVATION_REPORT }
    }
    catch (error) {
      client?.terminate()
      client = undefined
      loaded = false
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function reset(): Promise<void> {
    sessions.clear()
    if (!client)
      return
    await client.reset()
    loaded = true
  }

  async function* invoke(
    input: MediaPipePoseInput,
    options: ProviderInvokeOptions,
  ): ProviderStream<'pose', PoseFrame> {
    if (!loaded)
      throw new InferenceContractError({ behavior: 'stop', code: 'LOAD_FAILED', message: 'MediaPipe provider is not active. Call activate() first.' })

    try {
      const partial = await getClient().infer({
        ...input,
        jobs: input.jobs ?? ['pose', 'hands', 'face'],
      }, { signal: options.signal })
      const session = options.session ?? DEFAULT_PROVIDER_PROFILE_ID
      const previous = sessions.get(session)
      const frame = mergePoseFrames(previous, partial)
      sessions.set(session, frame)
      yield { value: frame, done: false, session: options.session }
    }
    catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        client?.terminate()
        client = undefined
        loaded = false
        sessions.clear()
      }
      throw error
    }
  }

  function terminate(): void {
    client?.terminate()
    client = undefined
    loaded = false
    sessions.clear()
  }

  return {
    manifest: MEDIAPIPE_PROVIDER_MANIFEST,
    activate,
    reset,
    invoke,
    terminate,
  }
}

let sharedProvider: MediaPipePoseProvider | undefined

export function getMediaPipeProvider(): MediaPipePoseProvider {
  sharedProvider ??= createMediaPipePoseProvider()
  return sharedProvider
}
