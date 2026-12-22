// PROTOTYPE — a provider that implements the inference SDK's provider contract
// over a storage-SDK handle. Its weights are read through that handle; it never
// receives the StorageHost, the backend or the platform's namespace table.

import type {
  ContractResult,
  InferenceProvider,
  InferenceProviderManifest,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '../../packages/inference-sdk/src/provider-contract/index'
import type { StorageHandle } from '../../packages/storage-sdk/src/types'

import {
  DEFAULT_PROVIDER_PROFILE_ID,
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  toContractFailure,
  unary,
} from '../../packages/inference-sdk/src/provider-contract/index'
import { decodeToneSpeech, TONE_WEIGHTS_KEY } from './tone-audio'

export interface ToneModelWeights {
  format: 'tone-asr-v1'
  modelId: string
  sampleRate: number
  bitMs: number
  leadInMs: number
  bitsPerChar: number
  toneHz: readonly [number, number]
}

export interface ToneAsrInput {
  /** A complete WAV file. The provider owns decoding this domain input. */
  audio: Uint8Array
  language?: string
}

export interface ToneAsrHost {
  /** The platform's explicit host capability: one read-only StorageHandle. */
  storage: StorageHandle
}

export interface ToneAsrProvider extends InferenceProvider<'text', ToneAsrInput, string> {
  readonly activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  readonly model: () => string | null
  readonly modelBytes: () => number | null
}

const decoder = new TextDecoder()

function validWeights(value: unknown): value is ToneModelWeights {
  if (!value || typeof value !== 'object')
    return false
  const candidate = value as Partial<ToneModelWeights>
  return candidate.format === 'tone-asr-v1'
    && typeof candidate.modelId === 'string'
    && Number.isFinite(candidate.sampleRate)
    && Number.isFinite(candidate.bitMs)
    && Number.isFinite(candidate.leadInMs)
    && candidate.bitsPerChar === 8
    && Array.isArray(candidate.toneHz)
    && candidate.toneHz.length === 2
    && candidate.toneHz.every(frequency => Number.isFinite(frequency))
}

export function createToneAsrProvider(host: ToneAsrHost): ToneAsrProvider {
  const manifest: InferenceProviderManifest<'convert'> = {
    id: 'tone-asr',
    kind: 'convert',
    name: 'Tone ASR (storage-weight probe)',
    providerVersion: '0.0.1',
    contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
    reads: ['audio'],
    writes: 'text',
    shape: 'unary',
    residency: 'resident',
    determinism: 'deterministic',
    statefulness: 'stateless',
    requirements: { worker: false, wasm: false },
  }

  let weights: ToneModelWeights | null = null
  let loaded: ProviderActivationReport | null = null
  let weightBytes: number | null = null
  let terminated = false

  async function activate(options?: ProviderActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    if (terminated) {
      return {
        ok: false,
        error: toContractFailure(new Error('The tone ASR provider is terminated.'), 'load'),
      }
    }

    try {
      const value = await host.storage.read(TONE_WEIGHTS_KEY)
      if (value.outcome !== 'found')
        throw new Error(`The model weight is not available through the supplied storage handle (${value.outcome}).`)

      const candidate: unknown = JSON.parse(decoder.decode(value.value))
      if (!validWeights(candidate))
        throw new Error('The storage entry is not a tone-asr-v1 model.')
      if (options?.model && options.model !== candidate.modelId)
        throw new Error(`This provider holds "${candidate.modelId}", not "${options.model}".`)

      weights = candidate
      weightBytes = value.value.byteLength
      loaded = {
        model: candidate.modelId,
        details: {
          source: `StorageHandle:${TONE_WEIGHTS_KEY}`,
          format: candidate.format,
          bytes: weightBytes,
        },
      }
      return { ok: true, value: loaded }
    }
    catch (error) {
      weights = null
      loaded = null
      weightBytes = null
      return {
        ok: false,
        error: toContractFailure(error, 'load'),
      }
    }
  }

  const invoke = unary<'text', ToneAsrInput, string>(async (input, options?: ProviderInvokeOptions) => {
    if (!weights) {
      const activation = await activate({
        profileId: options?.profileId ?? DEFAULT_PROVIDER_PROFILE_ID,
        signal: options?.signal,
      })
      if (!activation.ok)
        return activation
    }

    try {
      if (!weights)
        throw new Error('The model weight was not loaded.')
      return {
        ok: true,
        value: decodeToneSpeech(input.audio, weights),
      }
    }
    catch (error) {
      return {
        ok: false,
        error: toContractFailure(error, 'inference'),
      }
    }
  })

  return {
    manifest,
    activate,
    invoke,
    catalog: async () => ({
      ok: true as const,
      value: {
        models: [
          { id: 'tone-asr-v1', label: 'Tone ASR (storage-weight probe)' },
        ],
      },
    }),
    terminate() {
      terminated = true
      weights = null
      loaded = null
      weightBytes = null
    },
    model: () => loaded?.model ?? null,
    modelBytes: () => weightBytes,
  }
}
