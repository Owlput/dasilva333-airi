import type { PlatformTransport, PlatformTransportListener, PlatformWireHandler, PlatformWireReply, PlatformWireRequest } from '../transport'

import { errorMessageFrom } from '@moeru/std'

const PROTOCOL = 'airi-platform-transport/v1'
const CHANNEL_PREFIX = 'airi:platform:v1:'

export interface BroadcastChannelPlatformTransportOptions {
  /** The platform id whose same-origin tabs share this bus. */
  readonly platformId: string
  /** The logical endpoint id; it must match the platform instance's id. */
  readonly instanceId: string
  /** A missing reply settles as `unknown`. @default 5000 */
  readonly requestTimeoutMs?: number
  /** How long `listPeerIds` waits for currently listening peers. @default 100 */
  readonly peerDiscoveryTimeoutMs?: number
}

type Envelope
  = | { readonly protocol: typeof PROTOCOL, readonly kind: 'request', readonly id: string, readonly from: string, readonly to: string, readonly request: PlatformWireRequest }
    | { readonly protocol: typeof PROTOCOL, readonly kind: 'reply', readonly id: string, readonly from: string, readonly to: string, readonly reply: PlatformWireReply }
    | { readonly protocol: typeof PROTOCOL, readonly kind: 'probe', readonly id: string, readonly from: string }
    | { readonly protocol: typeof PROTOCOL, readonly kind: 'presence', readonly id: string, readonly from: string, readonly to: string }

interface PendingRequest {
  readonly targetInstanceId: string
  readonly resolve: (reply: PlatformWireReply) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface PendingProbe {
  readonly peers: Set<string>
  readonly resolve: (peerIds: readonly string[]) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function failure(outcome: 'unavailable' | 'unknown', reason: string): PlatformWireReply {
  return { outcome, reason }
}

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? String(error)
}

function isEnvelope(value: unknown): value is Envelope {
  if (!value || typeof value !== 'object')
    return false

  const candidate = value as Record<string, unknown>
  if (candidate.protocol !== PROTOCOL || typeof candidate.id !== 'string' || typeof candidate.from !== 'string' || !candidate.from)
    return false

  switch (candidate.kind) {
    case 'request':
      return typeof candidate.to === 'string' && candidate.request !== undefined
    case 'reply':
      return typeof candidate.to === 'string' && candidate.reply !== undefined
    case 'presence':
      return typeof candidate.to === 'string'
    case 'probe':
      return true
    default:
      return false
  }
}

/**
 * A same-origin browser-tab transport.
 *
 * `BroadcastChannel` delivers only between documents of the same origin, and exposes
 * no sender identity. `from` is therefore a cooperative logical endpoint id for
 * membership and routing, not authentication: all same-origin tabs remain one browser
 * authority and must not be treated as isolated security principals.
 */
export function createBroadcastChannelPlatformTransport(
  options: BroadcastChannelPlatformTransportOptions,
): PlatformTransport {
  if (!options.platformId)
    throw new Error('A BroadcastChannel platform transport needs a non-empty platform id.')
  if (!options.instanceId)
    throw new Error('A BroadcastChannel platform transport needs a non-empty instance id.')

  const requestTimeoutMs = options.requestTimeoutMs ?? 5_000
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0)
    throw new RangeError('requestTimeoutMs must be a positive finite number.')

  const peerDiscoveryTimeoutMs = options.peerDiscoveryTimeoutMs ?? 100
  if (!Number.isFinite(peerDiscoveryTimeoutMs) || peerDiscoveryTimeoutMs <= 0)
    throw new RangeError('peerDiscoveryTimeoutMs must be a positive finite number.')

  if (typeof BroadcastChannel === 'undefined')
    throw new Error('BroadcastChannel is not available in this runtime.')

  const instanceId = options.instanceId
  const channel = new BroadcastChannel(`${CHANNEL_PREFIX}${options.platformId}`)
  const pending = new Map<string, PendingRequest>()
  const probes = new Map<string, PendingProbe>()
  let handler: PlatformWireHandler | null = null
  let listening = false
  let closed = false

  function post(envelope: Envelope) {
    try {
      channel.postMessage(envelope)
    }
    catch {
      // The request/presence path owns timeout and cleanup; a failed post has nothing to settle here.
    }
  }

  function sendReply(to: string, id: string, reply: PlatformWireReply) {
    if (closed)
      return
    try {
      channel.postMessage({
        protocol: PROTOCOL,
        kind: 'reply',
        id,
        from: instanceId,
        to,
        reply,
      } satisfies Envelope)
    }
    catch {
      // The caller will observe a missing reply as `unknown`.
    }
  }

  async function handleRequest(envelope: Extract<Envelope, { kind: 'request' }>) {
    let reply: PlatformWireReply
    if (!handler) {
      reply = failure('unavailable', 'No platform transport listener is registered.')
    }
    else {
      try {
        reply = await handler(envelope.from, envelope.request)
      }
      catch (error) {
        reply = failure('unknown', errorMessage(error))
      }
    }
    sendReply(envelope.from, envelope.id, reply)
  }

  function onMessage(event: MessageEvent<unknown>) {
    if (closed || !isEnvelope(event.data))
      return

    const envelope = event.data
    if (envelope.from === instanceId)
      return

    switch (envelope.kind) {
      case 'request':
        if (envelope.to === instanceId)
          void handleRequest(envelope)
        break
      case 'reply': {
        if (envelope.to !== instanceId)
          break
        const pendingRequest = pending.get(envelope.id)
        if (!pendingRequest || pendingRequest.targetInstanceId !== envelope.from)
          break
        pending.delete(envelope.id)
        clearTimeout(pendingRequest.timer)
        pendingRequest.resolve(envelope.reply)
        break
      }
      case 'probe':
        if (listening) {
          post({
            protocol: PROTOCOL,
            kind: 'presence',
            id: envelope.id,
            from: instanceId,
            to: envelope.from,
          })
        }
        break
      case 'presence': {
        if (envelope.to !== instanceId)
          break
        const probe = probes.get(envelope.id)
        if (probe)
          probe.peers.add(envelope.from)
        break
      }
    }
  }

  channel.addEventListener('message', onMessage)

  function listen(newHandler: PlatformWireHandler): Promise<PlatformTransportListener> {
    if (listening)
      return Promise.reject(new Error('This BroadcastChannel platform transport is already listening.'))
    if (closed)
      return Promise.reject(new Error('This BroadcastChannel platform transport is closed.'))

    handler = newHandler
    listening = true

    return Promise.resolve({
      async close() {
        if (closed)
          return
        closed = true
        listening = false
        handler = null
        channel.removeEventListener('message', onMessage)

        for (const pendingRequest of pending.values()) {
          clearTimeout(pendingRequest.timer)
          pendingRequest.resolve(failure('unavailable', 'The platform transport was closed before a reply arrived.'))
        }
        pending.clear()

        for (const probe of probes.values()) {
          clearTimeout(probe.timer)
          probe.resolve([...probe.peers])
        }
        probes.clear()
        channel.close()
      },
    })
  }

  function request(targetInstanceId: string, wireRequest: PlatformWireRequest): Promise<PlatformWireReply> {
    if (closed)
      return Promise.resolve(failure('unavailable', 'The BroadcastChannel platform transport is closed.'))
    if (!targetInstanceId)
      return Promise.resolve(failure('unavailable', 'A BroadcastChannel platform request needs a target instance id.'))

    return new Promise((resolve) => {
      const id = globalThis.crypto.randomUUID()
      const timer = setTimeout(() => {
        if (pending.delete(id))
          resolve(failure('unknown', `No BroadcastChannel reply from platform endpoint "${targetInstanceId}" arrived within ${requestTimeoutMs} ms.`))
      }, requestTimeoutMs)

      pending.set(id, {
        targetInstanceId,
        resolve,
        timer,
      })

      try {
        channel.postMessage({
          protocol: PROTOCOL,
          kind: 'request',
          id,
          from: instanceId,
          to: targetInstanceId,
          request: wireRequest,
        } satisfies Envelope)
      }
      catch (error) {
        clearTimeout(timer)
        pending.delete(id)
        resolve(failure('unknown', errorMessage(error)))
      }
    })
  }

  function listPeerIds(): Promise<readonly string[]> {
    if (closed)
      return Promise.resolve([])

    return new Promise((resolve) => {
      const id = globalThis.crypto.randomUUID()
      const timer = setTimeout(() => {
        const probe = probes.get(id)
        if (!probe)
          return
        probes.delete(id)
        resolve([...probe.peers])
      }, peerDiscoveryTimeoutMs)

      probes.set(id, {
        peers: new Set(),
        resolve,
        timer,
      })
      post({
        protocol: PROTOCOL,
        kind: 'probe',
        id,
        from: instanceId,
      })
    })
  }

  return {
    listen,
    request,
    listPeerIds,
  }
}
