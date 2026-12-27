import type { PlatformInstance } from '@proj-airi/platform'

import type {
  InferenceRunPoll,
  InferenceSourceRunRequest,
  InferenceSourceRunService,
  ProviderListing,
  SourceBackedInferenceRun,
} from './inference-source-runs'
import type { ContractFailure, InferenceProviderManifest, ProviderQuery } from './provider-contract'

import {
  findProviderManifests,
  InferenceContractError,
  toContractFailure,
} from './provider-contract'

export const INFERENCE_REMOTE_PROTOCOL = 'airi-inference-remote/v1'
const INFERENCE_SDK_IDENTITY = 'inference'
export const DEFAULT_REMOTE_RUN_LEASE_MS = 15_000

/** A reusable, caller-scoped byte exchange with one remote inference SDK. */
export interface InferenceRemoteConnection {
  exchange: (message: Uint8Array) => Promise<Uint8Array>
  withdraw: () => Promise<void>
}

/**
 * The transport/lifecycle boundary the app supplies to the inference SDK.
 * Provider and source payloads are owned by the SDK; this environment only
 * enumerates inference instances and gives a scoped exchange to one of them.
 */
export interface InferenceRemoteEnvironment {
  listPeers: () => Promise<readonly string[]>
  connect: (instanceId: string) => Promise<InferenceRemoteConnection>
}

export interface InferenceRemoteOptions {
  readonly remote?: InferenceRemoteEnvironment
  readonly sourceResolver?: import('./inference-source-runs').InferenceSourceResolver
}

type RemoteRequest
  = | { protocol: string, id: string, op: 'list', query: ProviderQuery }
    | ({ protocol: string, id: string, op: 'start' } & InferenceSourceRunRequest)
    | { protocol: string, id: string, op: 'poll', runId: string, afterSequence: number, timeoutMs?: number }
    | { protocol: string, id: string, op: 'stop', runId: string }

type RemoteReply
  = | { protocol: string, id: string, ok: true, value?: unknown }
    | { protocol: string, id: string, ok: false, error: ContractFailure }

type RemoteRequestPayload
  = | { op: 'list', query: ProviderQuery }
    | ({ op: 'start' } & InferenceSourceRunRequest)
    | { op: 'poll', runId: string, afterSequence: number, timeoutMs?: number }
    | { op: 'stop', runId: string }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
let requestSequence = 0

function encodeJson(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function callRemote<T>(connection: InferenceRemoteConnection, request: RemoteRequestPayload): Promise<T> {
  const id = `inference-${++requestSequence}`
  const replyBytes = await connection.exchange(encodeJson({
    ...request,
    protocol: INFERENCE_REMOTE_PROTOCOL,
    id,
  }))
  let reply: unknown
  try {
    reply = JSON.parse(decoder.decode(replyBytes))
  }
  catch {
    throw new Error('The remote inference SDK returned malformed JSON.')
  }
  if (!isRecord(reply) || reply.protocol !== INFERENCE_REMOTE_PROTOCOL || reply.id !== id)
    throw new Error('The remote inference SDK returned an unexpected reply.')
  if (reply.ok !== true) {
    const error = isRecord(reply.error) ? reply.error as unknown as ContractFailure : toContractFailure(new Error('Remote inference failed.'))
    throw new InferenceContractError(error)
  }
  return reply.value as T
}

export function createRemoteProviderId(instanceId: string, providerId: string): string {
  return `remote-inference:${encodeURIComponent(instanceId)}/${encodeURIComponent(providerId)}`
}

export function parseRemoteProviderId(id: string): { instanceId: string, providerId: string } | undefined {
  if (!id.startsWith('remote-inference:'))
    return undefined
  const rest = id.slice('remote-inference:'.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash === rest.length - 1)
    return undefined
  try {
    return {
      instanceId: decodeURIComponent(rest.slice(0, slash)),
      providerId: decodeURIComponent(rest.slice(slash + 1)),
    }
  }
  catch {
    return undefined
  }
}

async function getRemotes(remote: InferenceRemoteEnvironment, query: ProviderQuery): Promise<ProviderListing[]> {
  const peers = await remote.listPeers()
  const listings = await Promise.all(peers.map(async (instanceId) => {
    let connection: InferenceRemoteConnection | undefined
    try {
      connection = await remote.connect(instanceId)
      const manifests = await callRemote<{ providers: InferenceProviderManifest[] }>(connection, {
        op: 'list',
        query,
      })
      return manifests.providers.map(manifest => ({
        id: createRemoteProviderId(instanceId, manifest.id),
        manifest,
        placement: 'remote' as const,
        instanceId,
      }))
    }
    catch {
      // A peer can disappear or refuse between enumeration and the call. It is
      // absent, not an invitation to use a local provider under another id.
      return []
    }
    finally {
      await connection?.withdraw().catch(() => {})
    }
  }))
  return listings.flat()
}

export async function listPlacedProviders(
  remote: InferenceRemoteEnvironment | undefined,
  query: ProviderQuery,
): Promise<ProviderListing[]> {
  const local: ProviderListing[] = findProviderManifests(query).map(manifest => ({
    id: manifest.id,
    manifest,
    placement: 'local',
  }))
  if (!remote)
    return local
  return [...local, ...await getRemotes(remote, query)]
}

export async function startRemoteSourceRun(
  remote: InferenceRemoteEnvironment,
  request: InferenceSourceRunRequest & { instanceId: string },
): Promise<SourceBackedInferenceRun> {
  const { instanceId, ...runRequest } = request
  const connection = await remote.connect(instanceId)
  let runId: string
  try {
    const started = await callRemote<{ runId: string }>(connection, {
      op: 'start',
      ...runRequest,
    })
    runId = started.runId
  }
  catch (error) {
    await connection.withdraw().catch(() => {})
    throw error
  }

  let stopped = false
  const stop = async () => {
    if (stopped)
      return
    stopped = true
    try {
      await callRemote(connection, { op: 'stop', runId }).catch(() => {})
    }
    finally {
      await connection.withdraw().catch(() => {})
    }
  }

  return {
    runId,
    stop,
    async* [Symbol.asyncIterator]() {
      try {
        let afterSequence = 0
        while (true) {
          const result = await callRemote<InferenceRunPoll>(connection, {
            op: 'poll',
            runId,
            afterSequence,
            timeoutMs: 1_000,
          })
          if (result.kind === 'timeout')
            continue
          if (result.kind === 'ended') {
            if (result.reason === 'failed' && result.error)
              throw new InferenceContractError(result.error)
            break
          }
          afterSequence = result.sequence
          yield result.value
        }
      }
      finally {
        await stop()
      }
    },
  }
}

function failureOf(error: unknown): ContractFailure {
  if (error instanceof InferenceContractError) {
    return {
      message: error.message,
      behavior: error.behavior,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
    }
  }
  return toContractFailure(error)
}

function success(id: string, value?: unknown): RemoteReply {
  return {
    protocol: INFERENCE_REMOTE_PROTOCOL,
    id,
    ok: true,
    ...(value === undefined ? {} : { value }),
  }
}

function failed(id: string, error: unknown): RemoteReply {
  return {
    protocol: INFERENCE_REMOTE_PROTOCOL,
    id,
    ok: false,
    error: failureOf(error),
  }
}

function decodeRemoteRequest(bytes: Uint8Array): RemoteRequest {
  const value: unknown = JSON.parse(decoder.decode(bytes))
  if (!isRecord(value)
    || value.protocol !== INFERENCE_REMOTE_PROTOCOL
    || typeof value.id !== 'string'
    || typeof value.op !== 'string') {
    throw new Error('Malformed remote inference request.')
  }
  if (value.op === 'list')
    return { protocol: INFERENCE_REMOTE_PROTOCOL, id: value.id, op: 'list', query: isRecord(value.query) ? value.query as ProviderQuery : {} }
  if (value.op === 'start' && typeof value.providerId === 'string' && typeof value.sourceId === 'string') {
    return {
      protocol: INFERENCE_REMOTE_PROTOCOL,
      id: value.id,
      op: 'start',
      providerId: value.providerId,
      sourceId: value.sourceId,
      ...(typeof value.profileId === 'string' ? { profileId: value.profileId } : {}),
    }
  }
  if (value.op === 'poll' && typeof value.runId === 'string' && typeof value.afterSequence === 'number') {
    return {
      protocol: INFERENCE_REMOTE_PROTOCOL,
      id: value.id,
      op: 'poll',
      runId: value.runId,
      afterSequence: value.afterSequence,
      ...(typeof value.timeoutMs === 'number' ? { timeoutMs: value.timeoutMs } : {}),
    }
  }
  if (value.op === 'stop' && typeof value.runId === 'string')
    return { protocol: INFERENCE_REMOTE_PROTOCOL, id: value.id, op: 'stop', runId: value.runId }
  throw new Error('Malformed remote inference request.')
}

export interface InferenceRemoteService {
  receive: (bytes: Uint8Array) => Promise<Uint8Array>
  /** Release lease timers without stopping the run service's own disposal. */
  dispose: () => void
}

export interface InferenceRemoteServiceOptions {
  /**
   * A remote run is abandoned when the consumer stops polling for this long.
   * Polls renew the lease. Keep this comfortably above one long-poll and
   * background-tab timer throttling.
   */
  readonly leaseMs?: number
}

/** The inference SDK owns this byte protocol; the platform only carries it. */
export function createInferenceRemoteService(
  runService: InferenceSourceRunService,
  options: InferenceRemoteServiceOptions = {},
): InferenceRemoteService {
  const leaseMs = options.leaseMs ?? DEFAULT_REMOTE_RUN_LEASE_MS
  if (!Number.isFinite(leaseMs) || leaseMs <= 0)
    throw new RangeError('A remote inference run lease must be a positive finite duration.')

  const leases = new Map<string, ReturnType<typeof setTimeout>>()

  function clearLease(runId: string): void {
    const timer = leases.get(runId)
    if (timer !== undefined)
      clearTimeout(timer)
    leases.delete(runId)
  }

  function renewLease(runId: string): void {
    clearLease(runId)
    const timer = setTimeout(() => {
      if (leases.get(runId) !== timer)
        return
      leases.delete(runId)
      const handle = runService.getRun(runId)
      if (handle)
        void handle.stop().catch(() => {})
    }, leaseMs)
    leases.set(runId, timer)
  }

  return {
    dispose() {
      for (const timer of leases.values())
        clearTimeout(timer)
      leases.clear()
    },
    async receive(bytes) {
      let id = ''
      try {
        const request = decodeRemoteRequest(bytes)
        id = request.id
        if (request.op === 'list') {
          return encodeJson(success(id, {
            providers: findProviderManifests(request.query),
          }))
        }
        if (request.op === 'start') {
          const handle = await runService.start({
            providerId: request.providerId,
            sourceId: request.sourceId,
            ...(request.profileId === undefined ? {} : { profileId: request.profileId }),
          })
          renewLease(handle.runId)
          return encodeJson(success(id, { runId: handle.runId }))
        }
        const handle = runService.getRun(request.runId)
        if (!handle)
          throw new Error(`Unknown inference run: ${request.runId}.`)
        if (request.op === 'poll') {
          renewLease(request.runId)
          const timeoutMs = Math.max(0, Math.min(request.timeoutMs ?? 1_000, 2_000))
          const result = await handle.poll(request.afterSequence, timeoutMs)
          if (result.kind === 'ended')
            clearLease(request.runId)
          return encodeJson(success(id, result))
        }
        clearLease(request.runId)
        await handle.stop()
        return encodeJson(success(id))
      }
      catch (error) {
        return encodeJson(failed(id, error))
      }
    },
  }
}

export function createPlatformInferenceRemoteEnvironment(
  platform: PlatformInstance | (() => PlatformInstance | undefined),
): InferenceRemoteEnvironment {
  const getPlatform = () => typeof platform === 'function' ? platform() : platform

  return {
    async listPeers() {
      const instance = getPlatform()
      if (!instance)
        return []
      const enumeration = await instance.enumerate()
      return [...new Set(enumeration.sdks
        .filter(sdk => sdk.identity === INFERENCE_SDK_IDENTITY
          && sdk.state === 'Active'
          && sdk.platformInstanceId !== instance.instanceId)
        .map(sdk => sdk.platformInstanceId))]
    },
    async connect(instanceId) {
      const instance = getPlatform()
      if (!instance)
        throw new Error('The inference platform instance is not available.')
      const result = await instance.requestCommunication({
        platformInstanceId: instanceId,
        sdkIdentity: INFERENCE_SDK_IDENTITY,
      })
      if (result.outcome !== 'granted')
        throw new Error(`The platform refused an inference grant for ${instanceId}: ${result.reason}.`)

      let withdrawn = false
      return {
        async exchange(message) {
          const reply = await result.grant.exchange(message)
          if (reply.outcome !== 'message')
            throw new Error(`The remote inference SDK refused the call (${reply.outcome}): ${reply.reason}`)
          return reply.message
        },
        async withdraw() {
          if (withdrawn)
            return
          withdrawn = true
          await result.grant.withdraw()
        },
      }
    },
  }
}
