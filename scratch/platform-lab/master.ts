// PROTOTYPE — standalone platform lab. Not imported by the application.
//
// This worker is the remote platform instance: it owns a storage host and the
// inference provider. The provider's only host capability is a read-only
// StorageHandle. The platform publishes the SDK declaration, issues
// communication grants and relays opaque messages; the inference SDK owns the
// message shape and decides whether to communicate at all.

import type { StorageHandle } from '../../packages/storage-sdk/src/types'
import type { RelayReply, RelayServer } from './grpc-relay'
import type { ToneAsrRelayHandler } from './inference-remote'
import type { ToneAsrProvider } from './tone-asr'

import { randomUUID } from 'node:crypto'
import { parentPort } from 'node:worker_threads'

import {
  DEFAULT_PROVIDER_PROFILE_ID,
  findProviders,
  registerProvider,
} from '../../packages/inference-sdk/src/provider-contract/index'
import { createStorageHost } from '../../packages/storage-sdk/src/host'
import { createMemoryBackend } from '../../packages/storage-sdk/src/testing/memory-backend'
import { startRelayServer } from './grpc-relay'
import { createToneAsrRelayHandler } from './inference-remote'
import { createToneAsrProvider } from './tone-asr'
import { createToneModelWeights, TONE_WEIGHTS_KEY } from './tone-audio'

type PlatformState = 'Starting' | 'Active' | 'Stopping' | 'Stopped'
type SdkState = 'Starting' | 'Active' | 'Stopping' | 'Stopped'

interface MembershipEntry {
  instance: string
  reachable: true
}

interface SdkTarget {
  platformInstance: string
  sdkIdentity: string
}

interface CommunicationGrant {
  handle: string
  callerScope: string
  target: SdkTarget
  active: boolean
}

interface WorkerRequest {
  id: number
  type: 'boot' | 'join' | 'enumerate' | 'stop-inference' | 'grant' | 'withdraw-grant'
  memberId?: string
  target?: SdkTarget
  grant?: string
}

const port = parentPort
if (!port)
  throw new Error('platform-lab master must run in a worker thread')

const PLATFORM = 'lab:platform'
const MASTER_INSTANCE = 'lab:main'
const membership = new Map<string, MembershipEntry>()
const grants = new Map<string, CommunicationGrant>()
let membershipRevision = 0
let windowScope: string | null = null

let platformState: PlatformState = 'Starting'
let sdkState: SdkState = 'Starting'
let storageHost: ReturnType<typeof createStorageHost> | null = null
let provider: ToneAsrProvider | null = null
let providerHandle: StorageHandle | null = null
let toneRelay: ToneAsrRelayHandler | null = null
let relayServer: RelayServer | null = null

function view() {
  return {
    platform: PLATFORM,
    membershipRevision,
    reportingInstance: MASTER_INSTANCE,
    complete: true,
    master: MASTER_INSTANCE,
    members: [
      {
        instance: MASTER_INSTANCE,
        platformState,
        reachability: 'reachable' as const,
        sdkIds: provider
          ? [provider.manifest.id]
          : [],
      },
      ...Array.from(membership.values()).map(member => ({
        instance: member.instance,
        platformState: 'Active',
        reachability: member.reachable ? 'reachable' as const : 'unknown' as const,
        sdkIds: [] as string[],
      })),
    ],
    sdks: provider && toneRelay
      ? [
          {
            identity: provider.manifest.id,
            platformInstance: MASTER_INSTANCE,
            state: sdkState,
            descriptor: toneRelay.descriptor,
          },
        ]
      : [],
  }
}

function targetAvailable(target: SdkTarget): boolean {
  return target.platformInstance === MASTER_INSTANCE
    && target.sdkIdentity === provider?.manifest.id
    && sdkState === 'Active'
    && toneRelay !== null
}

function grantCommunication(target: SdkTarget) {
  if (!windowScope || !membership.has(windowScope))
    throw new Error('No caller boundary has joined the platform.')
  if (!targetAvailable(target))
    throw new Error('The target SDK instance is unavailable.')

  const handle = `platform-grant:${randomUUID()}`
  const grant: CommunicationGrant = {
    handle,
    callerScope: windowScope,
    target: { ...target },
    active: true,
  }
  grants.set(handle, grant)
  return {
    grant: {
      handle,
      target: { ...grant.target },
    },
  }
}

function withdrawGrant(handle: string) {
  const grant = grants.get(handle)
  if (grant)
    grant.active = false
}

function withdrawGrantsFor(target: SdkTarget) {
  for (const grant of grants.values()) {
    if (grant.target.platformInstance === target.platformInstance
      && grant.target.sdkIdentity === target.sdkIdentity) {
      grant.active = false
    }
  }
}

async function relayMessage(grantHandle: string, payload: Uint8Array): Promise<RelayReply> {
  const grant = grants.get(grantHandle)
  if (!grant?.active || !membership.has(grant.callerScope)) {
    return {
      payload: new Uint8Array(),
      error: 'The communication grant is not valid or has been withdrawn.',
    }
  }

  if (!toneRelay || !targetAvailable(grant.target)) {
    return {
      payload: new Uint8Array(),
      error: 'The target SDK is unavailable.',
    }
  }

  try {
    return {
      payload: await toneRelay.handlePayload(payload),
      error: '',
    }
  }
  catch (error) {
    return {
      payload: new Uint8Array(),
      error: error instanceof Error
        ? error.message
        : String(error),
    }
  }
}

async function boot() {
  platformState = 'Starting'

  storageHost = createStorageHost({
    backends: {
      memory: createMemoryBackend(),
    },
  })
  const namespace = await storageHost.createNamespace({ backend: 'memory' })
  const weightsWriter = storageHost.issueHandle(namespace.id, ['read', 'change'])
  providerHandle = storageHost.issueHandle(namespace.id, ['read'])

  // The provider's explicit host interface is one read-only handle.
  const toneProvider = createToneAsrProvider({ storage: providerHandle })

  // With no weight in storage, activation fails through the provider contract.
  const beforeWeights = await toneProvider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })

  const weights = new TextEncoder().encode(JSON.stringify(createToneModelWeights()))
  const written = await weightsWriter.commit({
    puts: [
      { key: TONE_WEIGHTS_KEY, value: weights },
    ],
  })
  if (written.outcome !== 'committed')
    throw new Error(`Could not store the model weight: ${written.outcome}`)

  const afterWeights = await toneProvider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID })
  if (!afterWeights.ok)
    throw new Error(`The provider could not load weights from storage: ${afterWeights.error.message}`)

  storageHost.revokeHandle(weightsWriter)
  sdkState = 'Active'

  // Wire through the inference SDK's own capability registry.
  registerProvider({
    manifest: toneProvider.manifest,
    load: () => toneProvider,
  })
  const matches = await findProviders({
    kind: 'convert',
    reads: ['audio'],
    writes: 'text',
  })
  const resolved = matches.find(match => match.manifest.id === toneProvider.manifest.id)
  if (!resolved)
    throw new Error('The inference registry did not resolve the tone provider.')
  provider = resolved as unknown as ToneAsrProvider
  toneRelay = createToneAsrRelayHandler(provider)

  relayServer = await startRelayServer(async (call, callback) => {
    callback(null, await relayMessage(call.request.grant, call.request.payload))
  })

  membershipRevision++
  platformState = 'Active'

  return {
    enumeration: view(),
    diagnostics: {
      inference: {
        provider: provider.manifest.id,
        resolvedBy: 'kind=convert, reads=audio, writes=text',
        model: provider.model(),
        modelBytes: provider.modelBytes(),
        modelSource: `StorageHandle:${TONE_WEIGHTS_KEY}`,
        activationBeforeWeight: beforeWeights.ok ? 'loaded' : beforeWeights.error.code,
        activationAfterWeight: 'loaded',
      },
    },
    // Platform-internal control data. The platform client consumes this and
    // never gives it to the inference consumer.
    control: { endpoint: relayServer.endpoint },
  }
}

function join(memberId: string) {
  membership.set(memberId, { instance: memberId, reachable: true })
  windowScope = memberId
  membershipRevision++

  return {
    enumeration: view(),
  }
}

function stopInference() {
  if (!provider || !storageHost || !providerHandle) {
    return {
      ok: true,
      alreadyStopped: true,
      enumeration: view(),
    }
  }

  sdkState = 'Stopping'
  withdrawGrantsFor({ platformInstance: MASTER_INSTANCE, sdkIdentity: provider.manifest.id })
  provider.terminate()
  storageHost.revokeHandle(providerHandle)
  providerHandle = null
  sdkState = 'Stopped'

  return {
    ok: true,
    enumeration: view(),
  }
}

port.on('message', async (request: WorkerRequest) => {
  let response: Record<string, unknown>

  try {
    switch (request.type) {
      case 'boot': {
        const started = await boot()
        response = { ok: true, ...started }
        break
      }
      case 'join':
        response = {
          ok: true,
          ...join(request.memberId ?? 'anonymous'),
        }
        break
      case 'enumerate':
        response = {
          ok: true,
          enumeration: view(),
        }
        break
      case 'stop-inference':
        response = stopInference()
        break
      case 'grant':
        if (!request.target)
          throw new Error('A grant request needs a target SDK instance.')
        response = {
          ok: true,
          ...grantCommunication(request.target),
        }
        break
      case 'withdraw-grant':
        if (request.grant)
          withdrawGrant(request.grant)
        response = { ok: true }
        break
    }
  }
  catch (error) {
    response = {
      ok: false,
      error: error instanceof Error
        ? error.message
        : String(error),
    }
  }

  port.postMessage({ id: request.id, ...response })
})
