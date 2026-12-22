// PROTOTYPE — the platform API exposed to the window instance.
//
// It keeps the worker control channel and the gRPC client private. The consumer
// sees platform operations (join, enumerate, grant communication) only; it
// never sees an endpoint, service name or SDK payload shape.

import { Worker } from 'node:worker_threads'

import { createRelayClient } from './grpc-relay'

export interface PlatformSdkView {
  identity: string
  platformInstance: string
  state: string
  descriptor?: unknown
}

export interface PlatformMemberView {
  instance: string
  platformState: string
  reachability: 'reachable' | 'unreachable' | 'unknown'
  sdkIds: string[]
}

export interface PlatformEnumeration {
  platform: string
  membershipRevision: number
  reportingInstance: string
  complete: boolean
  master: string
  members: PlatformMemberView[]
  sdks: PlatformSdkView[]
}

export interface PlatformRelayReply {
  payload: Uint8Array
  error: string
}

export interface PlatformSdkTarget {
  platformInstance: string
  sdkIdentity: string
}

export interface PlatformCommunication {
  readonly target: PlatformSdkTarget
  exchange: (payload: Uint8Array) => Promise<PlatformRelayReply>
  withdraw: () => Promise<void>
}

export interface WindowPlatform {
  readonly diagnostics: unknown
  join: (memberId: string) => Promise<PlatformEnumeration>
  enumerate: () => Promise<PlatformEnumeration>
  grantCommunication: (target: PlatformSdkTarget) => Promise<PlatformCommunication>
  terminate: () => Promise<void>
}

interface Reply {
  id: number
  ok: boolean
  error?: string
  enumeration?: PlatformEnumeration
  diagnostics?: unknown
  control?: { endpoint: string }
  grant?: { handle: string, target: PlatformSdkTarget }
}

interface WorkerClient {
  worker: Worker
  request: (message: Record<string, unknown>) => Promise<Reply>
}

function spawnMasterWorker(): WorkerClient {
  const worker = new Worker(new URL('./master.ts', import.meta.url))
  const pending = new Map<number, { resolve: (reply: Reply) => void, reject: (error: Error) => void }>()
  let nextId = 0

  worker.on('message', (reply: Reply) => {
    const waiter = pending.get(reply.id)
    if (!waiter)
      return
    pending.delete(reply.id)
    if (!reply.ok)
      waiter.reject(new Error(reply.error ?? 'platform rejected the request'))
    else
      waiter.resolve(reply)
  })

  worker.on('error', (error) => {
    const failure = error instanceof Error
      ? error
      : new Error(String(error))
    for (const waiter of pending.values())
      waiter.reject(failure)
    pending.clear()
  })

  return {
    worker,
    request(message) {
      const id = ++nextId
      return new Promise<Reply>((resolve, reject) => {
        pending.set(id, { resolve, reject })
        worker.postMessage({ id, ...message })
      })
    },
  }
}

export async function startWindowPlatform(): Promise<WindowPlatform> {
  const master = spawnMasterWorker()
  const booted = await master.request({ type: 'boot' })
  const endpoint = booted.control?.endpoint
  if (!endpoint) {
    await master.worker.terminate()
    throw new Error('The remote platform did not start its message relay.')
  }

  const relayClient = await createRelayClient(endpoint)

  return {
    diagnostics: booted.diagnostics,

    async join(memberId) {
      const joined = await master.request({ type: 'join', memberId })
      if (!joined.enumeration)
        throw new Error('The platform returned no enumeration.')
      return joined.enumeration
    },

    async enumerate() {
      const enumerated = await master.request({ type: 'enumerate' })
      if (!enumerated.enumeration)
        throw new Error('The platform returned no enumeration.')
      return enumerated.enumeration
    },

    async grantCommunication(target) {
      const granted = await master.request({ type: 'grant', target })
      if (!granted.grant)
        throw new Error('The platform issued no communication grant.')

      const grant = granted.grant
      return {
        target: grant.target,
        exchange(payload) {
          return relayClient.exchange({ grant: grant.handle, payload })
        },
        async withdraw() {
          await master.request({ type: 'withdraw-grant', grant: grant.handle })
        },
      }
    },

    async terminate() {
      relayClient.close()
      await master.worker.terminate()
    },
  }
}
