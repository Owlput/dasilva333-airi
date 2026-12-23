import type { PlatformTransport, PlatformTransportListener, PlatformWireHandler, PlatformWireReply, PlatformWireRequest } from '../transport'

import { errorMessageFrom } from '@moeru/std'

export interface MessagePortPlatformPeer {
  /**
   * The caller scope this port represents. The host establishes this label when
   * wiring the port; the transport never accepts a caller id from a message.
   */
  readonly instanceId: string
  readonly port: MessagePort
}

export interface MessagePortPlatformTransportOptions {
  readonly peers: readonly MessagePortPlatformPeer[]
  /**
   * A request whose reply does not arrive in time settles as `unknown`; sending
   * cannot be recalled and the remote side may have accepted it.
   *
   * @default 30000
   */
  readonly requestTimeoutMs?: number
}

type PortEnvelope
  = | { readonly kind: 'request', readonly id: string, readonly request: PlatformWireRequest }
    | { readonly kind: 'reply', readonly id: string, readonly reply: PlatformWireReply }

interface PendingRequest {
  readonly resolve: (reply: PlatformWireReply) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface PortPeer {
  readonly instanceId: string
  readonly port: MessagePort
  reachable: boolean
  readonly pending: Map<string, PendingRequest>
}

function failure(outcome: 'unavailable' | 'unknown', reason: string): PlatformWireReply {
  return { outcome, reason }
}

function isPortEnvelope(value: unknown): value is PortEnvelope {
  if (!value || typeof value !== 'object')
    return false
  const candidate = value as { kind?: unknown, id?: unknown, request?: unknown, reply?: unknown }
  if (candidate.kind === 'request')
    return typeof candidate.id === 'string' && candidate.request !== undefined
  if (candidate.kind === 'reply')
    return typeof candidate.id === 'string' && candidate.reply !== undefined
  return false
}

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? (String(error))
}

/**
 * A transferable-value transport over host-wired `MessagePort`s.
 *
 * Each port is owned by this transport and represents exactly one peer. The
 * host decides which port belongs to which platform instance; messages cannot
 * choose or alter the caller scope. `postMessage` clones the wire request and
 * reply, so live objects do not cross the boundary. The adapter works in a
 * Web Worker, an iframe or Node's `MessageChannel`.
 */
export function createMessagePortPlatformTransport(
  options: MessagePortPlatformTransportOptions,
): PlatformTransport {
  const timeoutMs = options.requestTimeoutMs ?? 30_000
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new RangeError('requestTimeoutMs must be a positive finite number.')

  const peers = new Map<string, PortPeer>()
  for (const peer of options.peers) {
    if (!peer.instanceId)
      throw new Error('A message-port platform peer needs a non-empty instance id.')
    if (peers.has(peer.instanceId))
      throw new Error(`The message-port transport already has a peer named "${peer.instanceId}".`)
    peers.set(peer.instanceId, {
      instanceId: peer.instanceId,
      port: peer.port,
      reachable: true,
      pending: new Map(),
    })
  }

  let handler: PlatformWireHandler | null = null
  let listening = false
  let closed = false
  const listeners: Array<{
    readonly peer: PortPeer
    readonly onMessage: (event: MessageEvent) => void
    readonly onMessageError: () => void
    readonly onClose: () => void
  }> = []

  function settlePending(peer: PortPeer, reply: PlatformWireReply) {
    for (const pending of peer.pending.values()) {
      clearTimeout(pending.timer)
      pending.resolve(reply)
    }
    peer.pending.clear()
  }

  function markUnreachable(peer: PortPeer) {
    peer.reachable = false
    settlePending(peer, failure('unavailable', `The message-port peer "${peer.instanceId}" is no longer reachable.`))
  }

  function sendReply(peer: PortPeer, id: string, reply: PlatformWireReply) {
    try {
      peer.port.postMessage({ kind: 'reply', id, reply } satisfies PortEnvelope)
    }
    catch {
      try {
        peer.port.postMessage({
          kind: 'reply',
          id,
          reply: failure('unknown', 'The platform reply could not be transferred across the message port.'),
        } satisfies PortEnvelope)
      }
      catch {
        markUnreachable(peer)
      }
    }
  }

  async function handleRequest(peer: PortPeer, id: string, request: PlatformWireRequest) {
    if (!handler) {
      sendReply(peer, id, failure('unavailable', 'No platform transport listener is registered.'))
      return
    }

    let reply: PlatformWireReply
    try {
      reply = await handler(peer.instanceId, request)
    }
    catch (error) {
      reply = failure('unknown', errorMessage(error))
    }
    sendReply(peer, id, reply)
  }

  function listen(newHandler: PlatformWireHandler): Promise<PlatformTransportListener> {
    if (listening)
      return Promise.reject(new Error('This message-port platform transport is already listening.'))
    if (closed)
      return Promise.reject(new Error('This message-port platform transport is closed.'))

    listening = true
    handler = newHandler

    for (const peer of peers.values()) {
      const onMessage = (event: MessageEvent) => {
        if (!isPortEnvelope(event.data))
          return
        if (event.data.kind === 'reply') {
          const pending = peer.pending.get(event.data.id)
          if (!pending)
            return
          peer.pending.delete(event.data.id)
          clearTimeout(pending.timer)
          pending.resolve(event.data.reply)
          return
        }
        handleRequest(peer, event.data.id, event.data.request).catch(() => {})
      }
      const onMessageError = () => {
        markUnreachable(peer)
      }
      const onClose = () => {
        markUnreachable(peer)
      }

      peer.port.addEventListener('message', onMessage)
      peer.port.addEventListener('messageerror', onMessageError)
      peer.port.addEventListener('close', onClose)
      peer.port.start()
      listeners.push({
        peer,
        onMessage,
        onMessageError,
        onClose,
      })
    }

    return Promise.resolve({
      close() {
        if (closed)
          return Promise.resolve()
        closed = true
        listening = false
        handler = null
        for (const listener of listeners.splice(0)) {
          listener.peer.port.removeEventListener('message', listener.onMessage)
          listener.peer.port.removeEventListener('messageerror', listener.onMessageError)
          listener.peer.port.removeEventListener('close', listener.onClose)
          listener.peer.port.close()
        }
        for (const peer of peers.values())
          settlePending(peer, failure('unavailable', 'The platform transport was closed before a reply arrived.'))
        return Promise.resolve()
      },
    })
  }

  function request(targetInstanceId: string, wireRequest: PlatformWireRequest): Promise<PlatformWireReply> {
    if (closed)
      return Promise.resolve(failure('unavailable', 'The platform transport is closed.'))

    const peer = peers.get(targetInstanceId)
    if (!peer)
      return Promise.resolve(failure('unavailable', `No message-port peer "${targetInstanceId}" is wired to this platform instance.`))
    if (!peer.reachable)
      return Promise.resolve(failure('unavailable', `The message-port peer "${targetInstanceId}" is no longer reachable.`))

    return new Promise((resolve) => {
      const id = globalThis.crypto.randomUUID()
      const timer = setTimeout(() => {
        if (peer.pending.delete(id))
          resolve(failure('unknown', `No reply from message-port peer "${targetInstanceId}" arrived within ${timeoutMs} ms.`))
      }, timeoutMs)
      peer.pending.set(id, { resolve, timer })

      try {
        peer.port.postMessage({ kind: 'request', id, request: wireRequest } satisfies PortEnvelope)
      }
      catch (error) {
        const pending = peer.pending.get(id)
        if (pending) {
          clearTimeout(pending.timer)
          peer.pending.delete(id)
        }
        resolve(failure('unknown', errorMessage(error)))
      }
    })
  }

  return {
    listen,
    request,
    listPeerIds() {
      return [
        ...peers.keys(),
      ]
    },
  }
}
