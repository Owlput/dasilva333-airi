// PROTOTYPE — inference-SDK-side remote provider adapter.
//
// The platform carries only opaque bytes through an issued communication grant.
// This module owns the actual inference call shape: the payload, its
// operations, its audio encoding and the provider-level result. It exposes a
// normal inference provider on the consumer side and discovers one from a
// platform enumeration.

import type {
  ContractFailure,
  ContractResult,
  InferenceProvider,
  InferenceProviderManifest,
  ProviderActivationReport,
} from '../../packages/inference-sdk/src/provider-contract/index'
import type { ToneAsrInput, ToneAsrProvider } from './tone-asr'

import { Buffer } from 'node:buffer'

import { settle } from '../../packages/inference-sdk/src/consume'
import {
  DEFAULT_PROVIDER_PROFILE_ID,
  isCompatibleProviderManifest,
  toContractFailure,
  unary,
} from '../../packages/inference-sdk/src/provider-contract/index'

export interface RemoteSdkView {
  identity: string
  platformInstance: string
  state?: string
  descriptor?: unknown
}

export interface RemoteEnumerationView {
  sdks?: readonly RemoteSdkView[]
}

export interface RemoteSdkTarget {
  platformInstance: string
  sdkIdentity: string
}

export interface RemoteCommunication {
  readonly target: RemoteSdkTarget
  exchange: (payload: Uint8Array) => Promise<{
    payload: Uint8Array
    error: string
  }>
  withdraw: () => Promise<void>
}

export interface DiscoveredToneAsrProvider {
  manifest: InferenceProviderManifest
  target: RemoteSdkTarget
}

type ToneAsrRpcRequest
  = | { op: 'invoke', profileId: string, input: { audio: string, language?: string } }
    | { op: 'activate', profileId: string, model?: string }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function encodeJson(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

function decodeJson<T>(value: Uint8Array): T {
  return JSON.parse(decoder.decode(value)) as T
}

function encodeInvoke(input: ToneAsrInput, profileId: string): Uint8Array {
  return encodeJson({
    op: 'invoke',
    profileId,
    input: {
      audio: Buffer.from(input.audio).toString('base64'),
      ...(input.language === undefined
        ? {}
        : { language: input.language }),
    },
  } satisfies ToneAsrRpcRequest)
}

function decodeInvoke(request: Extract<ToneAsrRpcRequest, { op: 'invoke' }>): ToneAsrInput {
  if (typeof request.input?.audio !== 'string')
    throw new TypeError('The inference SDK payload has no audio bytes.')
  return {
    audio: new Uint8Array(Buffer.from(request.input.audio, 'base64')),
    ...(request.input.language === undefined
      ? {}
      : { language: request.input.language }),
  }
}

function errorResult(error: unknown, phase: 'load' | 'inference' = 'inference'): { ok: false, error: ContractFailure } {
  return {
    ok: false,
    error: toContractFailure(error, phase),
  }
}

/**
 * The provider side of the inference SDK's remote interface. It owns the
 * SDK-defined payload; the platform never reads it.
 */
export interface ToneAsrRelayHandler {
  descriptor: InferenceProviderManifest
  handlePayload: (payload: Uint8Array) => Promise<Uint8Array>
}

export function createToneAsrRelayHandler(provider: ToneAsrProvider): ToneAsrRelayHandler {
  return {
    descriptor: provider.manifest,

    async handlePayload(payload) {
      let request: ToneAsrRpcRequest
      try {
        request = decodeJson<ToneAsrRpcRequest>(payload)
      }
      catch (error) {
        return encodeJson(errorResult(error))
      }

      try {
        if (request.op === 'activate') {
          return encodeJson(await provider.activate({
            profileId: request.profileId,
            model: request.model,
          }))
        }
        if (request.op === 'invoke') {
          const value = await settle(provider.invoke(
            decodeInvoke(request),
            { profileId: request.profileId },
          ))
          return encodeJson({ ok: true, value } satisfies ContractResult<string>)
        }
        throw new Error('The inference SDK payload names an unknown operation.')
      }
      catch (error) {
        return encodeJson(errorResult(error, request.op === 'activate'
          ? 'load'
          : 'inference'))
      }
    },
  }
}

function usableManifest(value: unknown): InferenceProviderManifest | null {
  if (!value || typeof value !== 'object')
    return null
  const candidate = value as Partial<InferenceProviderManifest>
  if (typeof candidate.id !== 'string'
    || typeof candidate.kind !== 'string'
    || typeof candidate.writes !== 'string'
    || !Array.isArray(candidate.reads)
    || !candidate.contractVersion
    || !isCompatibleProviderManifest(candidate as InferenceProviderManifest)) {
    return null
  }
  return candidate as InferenceProviderManifest
}

/**
 * The consumer-side provider returned by discovery. Its `invoke` is the same
 * inference SDK stream interface as a local provider; there is no transport or
 * platform operation in this type.
 */
export function createRemoteToneAsrProvider(
  manifest: InferenceProviderManifest,
  communication: RemoteCommunication,
): InferenceProvider<'text', ToneAsrInput, string> {
  let terminated = false

  async function call(payload: Uint8Array) {
    if (terminated)
      throw new Error('The remote inference provider is terminated.')
    const response = await communication.exchange(payload)
    if (response.error)
      throw new Error(response.error)
    return response.payload
  }

  return {
    manifest,

    async activate(options) {
      try {
        const result = decodeJson<ContractResult<ProviderActivationReport>>(await call(
          encodeJson({
            op: 'activate',
            profileId: options?.profileId ?? DEFAULT_PROVIDER_PROFILE_ID,
            ...(options?.model === undefined
              ? {}
              : { model: options.model }),
          } satisfies ToneAsrRpcRequest),
        ))
        return result
      }
      catch (error) {
        return errorResult(error, 'load')
      }
    },

    invoke: unary<'text', ToneAsrInput, string>(async (input, options) => {
      try {
        const result = decodeJson<ContractResult<string>>(await call(
          encodeInvoke(input, options?.profileId ?? DEFAULT_PROVIDER_PROFILE_ID),
        ))
        return result
      }
      catch (error) {
        return errorResult(error)
      }
    }),

    terminate() {
      if (terminated)
        return
      terminated = true
      void communication.withdraw().catch(() => {})
    },
  }
}

export interface RemoteCommunicationProvider {
  grantCommunication: (target: RemoteSdkTarget) => Promise<RemoteCommunication>
}

export interface RemoteToneAsrConnection {
  target: RemoteSdkTarget
  provider: InferenceProvider<'text', ToneAsrInput, string>
  withdraw: () => Promise<void>
}

/**
 * Bind a discovered provider to an authorized communication path. The inference
 * SDK owns this step: it chooses the candidate, asks the platform for a grant
 * for that target and exposes only an ordinary provider to its consumer.
 */
export async function connectRemoteToneAsrProvider(
  platform: RemoteCommunicationProvider,
  candidate: DiscoveredToneAsrProvider,
): Promise<RemoteToneAsrConnection> {
  const communication = await platform.grantCommunication(candidate.target)
  if (communication.target.platformInstance !== candidate.target.platformInstance
    || communication.target.sdkIdentity !== candidate.target.sdkIdentity) {
    throw new Error('The communication grant does not bind the discovered target.')
  }

  return {
    target: candidate.target,
    provider: createRemoteToneAsrProvider(candidate.manifest, communication),
    withdraw: () => communication.withdraw(),
  }
}

/**
 * Infer an inference provider from platform enumeration. The platform supplies
 * only the SDK's declaration and target identity; this function owns the
 * semantic matching against the inference SDK's contract. It does not contact
 * the target or request a communication grant.
 */
export function discoverRemoteToneAsrProviders(
  enumeration: RemoteEnumerationView,
): DiscoveredToneAsrProvider[] {
  const providers: DiscoveredToneAsrProvider[] = []

  for (const sdk of enumeration.sdks ?? []) {
    const manifest = usableManifest(sdk.descriptor)
    if (!manifest
      || sdk.state !== 'Active'
      || sdk.identity !== manifest.id
      || manifest.kind !== 'convert'
      || manifest.writes !== 'text'
      || !manifest.reads.includes('audio')) {
      continue
    }

    providers.push({
      manifest,
      target: {
        platformInstance: sdk.platformInstance,
        sdkIdentity: sdk.identity,
      },
    })
  }

  return providers
}
