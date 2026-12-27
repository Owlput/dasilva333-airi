import type {
  PlatformRelayErrorFrame,
  PlatformRelayRequestFrame,
  PlatformRelayRoutedRequestFrame,
  PlatformRelayServerFrame,
} from '@proj-airi/server-shared/types'

import type {
  PlatformTransport,
  PlatformTransportListener,
  PlatformWireHandler,
  PlatformWireReply,
  PlatformWireRequest,
} from '../transport'

import superjson from 'superjson'

import { errorMessageFrom } from '@moeru/std'
import { PLATFORM_RELAY_PROTOCOL } from '@proj-airi/server-shared/types'

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000
const DEFAULT_RECONNECT_DELAY_MS = 500
const DEFAULT_MAX_RECONNECT_DELAY_MS = 15_000
const DEFAULT_DEDUPE_RETENTION_MS = 5 * 60_000
const DEFAULT_DEDUPE_MAX_ENTRIES = 4_096

export interface WebSocketPlatformTransportOptions {
  readonly url: string | URL
  readonly platformId: string
  readonly instanceId: string
  readonly getToken: () => string | Promise<string>
  readonly requestTimeoutMs?: number
  readonly connectTimeoutMs?: number
  readonly heartbeatIntervalMs?: number
  readonly reconnectDelayMs?: number
  readonly maxReconnectDelayMs?: number
  readonly dedupeRetentionMs?: number
  readonly dedupeMaxEntries?: number
  readonly now?: () => number
  readonly createSocket?: (url: string) => WebSocket
  readonly createMessageId?: () => string
}

interface PendingRequest {
  readonly targetInstanceId: string
  readonly messageId: string
  readonly payload: string
  readonly resolve: (reply: PlatformWireReply) => void
  readonly timer: ReturnType<typeof setTimeout>
  sentOn: WebSocket | null
}

interface DedupeEntry {
  state: 'running' | 'done'
  promise: Promise<PlatformWireReply>
  reply?: PlatformWireReply
  expiresAt?: number
}

interface ConnectionAttempt {
  readonly socket: WebSocket
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  settled: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPeerList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function parseServerFrame(raw: unknown): PlatformRelayServerFrame | null {
  if (typeof raw !== 'string')
    return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  }
  catch {
    return null
  }
  if (!isRecord(value) || value.protocol !== PLATFORM_RELAY_PROTOCOL)
    return null

  switch (value.type) {
    case 'welcome':
      if (typeof value.instanceId !== 'string' || !isPeerList(value.peers))
        return null
      return {
        protocol: PLATFORM_RELAY_PROTOCOL,
        type: 'welcome',
        instanceId: value.instanceId,
        peers: value.peers,
      }
    case 'peers':
      if (!isPeerList(value.peers))
        return null
      return { protocol: PLATFORM_RELAY_PROTOCOL, type: 'peers', peers: value.peers }
    case 'request':
    case 'reply':
      if (typeof value.from !== 'string'
        || typeof value.to !== 'string'
        || typeof value.messageId !== 'string'
        || typeof value.payload !== 'string') {
        return null
      }
      return value.type === 'request'
        ? {
            protocol: PLATFORM_RELAY_PROTOCOL,
            type: 'request',
            from: value.from,
            to: value.to,
            messageId: value.messageId,
            payload: value.payload,
          }
        : {
            protocol: PLATFORM_RELAY_PROTOCOL,
            type: 'reply',
            from: value.from,
            to: value.to,
            messageId: value.messageId,
            payload: value.payload,
          }
    case 'error':
      if (typeof value.code !== 'string' || typeof value.message !== 'string')
        return null
      return {
        protocol: PLATFORM_RELAY_PROTOCOL,
        type: 'error',
        code: value.code as PlatformRelayErrorFrame['code'],
        message: value.message,
        ...(typeof value.messageId === 'string' ? { messageId: value.messageId } : {}),
      }
    case 'pong':
      return { protocol: PLATFORM_RELAY_PROTOCOL, type: 'pong' }
    default:
      return null
  }
}

function failure(outcome: 'unavailable' | 'unknown', reason: string): PlatformWireReply {
  return { outcome, reason }
}

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? String(error)
}

function positiveFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new RangeError(`${name} must be a positive finite number.`)
  return value
}

/**
 * Platform transport over the authenticated relay hosted by apps/server.
 *
 * The transport owns the socket lifecycle, reconnects, and one inbound
 * message-id dedupe cache. Reconnect retries reuse the same message id, so a
 * target that already executed an operation returns its cached reply instead of
 * starting a second run.
 */
export function createWebSocketPlatformTransport(options: WebSocketPlatformTransportOptions): PlatformTransport {
  const url = options.url.toString()
  if (!options.platformId)
    throw new Error('The WebSocket platform transport needs a platform id.')
  if (!options.instanceId)
    throw new Error('The WebSocket platform transport needs an instance id.')

  const requestTimeoutMs = positiveFinite(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, 'requestTimeoutMs')
  const connectTimeoutMs = positiveFinite(options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, 'connectTimeoutMs')
  const heartbeatIntervalMs = positiveFinite(options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS, 'heartbeatIntervalMs')
  const reconnectDelayMs = positiveFinite(options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS, 'reconnectDelayMs')
  const maxReconnectDelayMs = positiveFinite(options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS, 'maxReconnectDelayMs')
  const dedupeRetentionMs = positiveFinite(options.dedupeRetentionMs ?? DEFAULT_DEDUPE_RETENTION_MS, 'dedupeRetentionMs')
  const dedupeMaxEntries = positiveFinite(options.dedupeMaxEntries ?? DEFAULT_DEDUPE_MAX_ENTRIES, 'dedupeMaxEntries')
  const now = options.now ?? Date.now
  const createSocket = options.createSocket ?? ((target: string) => new globalThis.WebSocket(target))
  const createMessageId = options.createMessageId ?? (() => globalThis.crypto.randomUUID())

  const pending = new Map<string, PendingRequest>()
  const dedupe = new Map<string, DedupeEntry>()
  const peers = new Set<string>()
  let handler: PlatformWireHandler | null = null
  let listening = false
  let closed = false
  let ready = false
  let socket: WebSocket | null = null
  let attempt: ConnectionAttempt | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null

  function sendText(ws: WebSocket, frame: unknown): boolean {
    if (ws.readyState !== 1)
      return false
    try {
      ws.send(JSON.stringify(frame))
      return true
    }
    catch {
      return false
    }
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  function startHeartbeat(ws: WebSocket): void {
    stopHeartbeat()
    heartbeatTimer = setInterval(() => {
      if (ws === socket && ready)
        sendText(ws, { protocol: PLATFORM_RELAY_PROTOCOL, type: 'ping' })
    }, heartbeatIntervalMs)
  }

  function failAttempt(current: ConnectionAttempt, error: Error): void {
    if (current.settled)
      return
    current.settled = true
    clearTimeout(current.timer)
    if (attempt === current)
      attempt = null
    current.reject(error)
  }

  function sendReplyFrame(targetInstanceId: string, messageId: string, reply: PlatformWireReply): void {
    if (!socket || !ready)
      return
    let payload: string
    try {
      payload = superjson.stringify(reply)
    }
    catch (error) {
      payload = superjson.stringify(failure('unknown', errorMessage(error)))
    }
    sendText(socket, {
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'reply',
      messageId,
      to: targetInstanceId,
      payload,
    })
  }

  function trimDedupe(): void {
    if (dedupe.size <= dedupeMaxEntries)
      return
    for (const [key, entry] of dedupe) {
      if (dedupe.size <= dedupeMaxEntries)
        break
      if (entry.state === 'done')
        dedupe.delete(key)
    }
  }

  function handleIncomingRequest(frame: PlatformRelayRoutedRequestFrame): void {
    if (!handler) {
      sendReplyFrame(frame.from, frame.messageId, failure('unavailable', 'No platform transport listener is registered.'))
      return
    }
    const key = `${frame.from}\0${frame.messageId}`
    const existing = dedupe.get(key)
    if (existing) {
      if (existing.state === 'running') {
        void existing.promise.then(reply => sendReplyFrame(frame.from, frame.messageId, reply))
        return
      }
      if (existing.reply && existing.expiresAt && existing.expiresAt > now()) {
        sendReplyFrame(frame.from, frame.messageId, existing.reply)
        return
      }
      sendReplyFrame(frame.from, frame.messageId, failure('unknown', 'This message id has expired; the request was not executed again.'))
      return
    }

    let request: PlatformWireRequest
    try {
      request = superjson.parse<PlatformWireRequest>(frame.payload)
    }
    catch (error) {
      sendReplyFrame(frame.from, frame.messageId, failure('unknown', `The platform request could not be decoded: ${errorMessage(error)}`))
      return
    }

    const entry: DedupeEntry = {
      state: 'running',
      promise: Promise.resolve(failure('unknown', 'The platform request did not settle.')),
    }
    entry.promise = (async () => {
      try {
        return await handler!(frame.from, request)
      }
      catch (error) {
        return failure('unknown', errorMessage(error))
      }
    })()
    dedupe.set(key, entry)
    void entry.promise.then((reply) => {
      entry.state = 'done'
      entry.reply = reply
      entry.expiresAt = now() + dedupeRetentionMs
      sendReplyFrame(frame.from, frame.messageId, reply)
      trimDedupe()
    })
  }

  function resolvePending(reply: PlatformWireReply, messageId: string): void {
    const current = pending.get(messageId)
    if (!current)
      return
    clearTimeout(current.timer)
    pending.delete(messageId)
    current.resolve(reply)
  }

  function handleServerError(frame: PlatformRelayErrorFrame): void {
    if (!frame.messageId)
      return
    const outcome = frame.code === 'unavailable' || frame.code === 'invalid-target' ? 'unavailable' : 'unknown'
    resolvePending(failure(outcome, frame.message), frame.messageId)
  }

  function replayPending(): void {
    if (!ready || !socket)
      return
    const activeSocket = socket
    for (const request of pending.values()) {
      if (request.sentOn === activeSocket || !peers.has(request.targetInstanceId))
        continue
      const frame: PlatformRelayRequestFrame = {
        protocol: PLATFORM_RELAY_PROTOCOL,
        type: 'request',
        messageId: request.messageId,
        to: request.targetInstanceId,
        payload: request.payload,
      }
      if (sendText(activeSocket, frame))
        request.sentOn = activeSocket
    }
  }

  function handleMessage(ws: WebSocket, raw: unknown): void {
    if (ws !== socket)
      return
    const frame = parseServerFrame(raw)
    if (!frame)
      return

    if (!ready) {
      if (frame.type === 'welcome') {
        const current = attempt
        if (!current || current.socket !== ws)
          return
        if (frame.instanceId !== options.instanceId) {
          failAttempt(current, new Error('The relay assigned a different platform instance id.'))
          ws.close(1008, 'instance-mismatch')
          return
        }
        current.settled = true
        clearTimeout(current.timer)
        attempt = null
        ready = true
        reconnectAttempt = 0
        peers.clear()
        for (const peer of frame.peers)
          peers.add(peer)
        startHeartbeat(ws)
        replayPending()
        current.resolve()
        return
      }
      if (frame.type === 'error') {
        const current = attempt
        if (current)
          failAttempt(current, new Error(frame.message))
        ws.close()
      }
      return
    }

    switch (frame.type) {
      case 'peers':
        peers.clear()
        for (const peer of frame.peers)
          peers.add(peer)
        replayPending()
        break
      case 'request':
        if (frame.to === options.instanceId)
          handleIncomingRequest(frame)
        break
      case 'reply': {
        if (frame.to !== options.instanceId)
          break
        const current = pending.get(frame.messageId)
        if (!current || current.targetInstanceId !== frame.from)
          break
        let reply: PlatformWireReply
        try {
          reply = superjson.parse<PlatformWireReply>(frame.payload)
        }
        catch (error) {
          reply = failure('unknown', `The platform reply could not be decoded: ${errorMessage(error)}`)
        }
        resolvePending(reply, frame.messageId)
        break
      }
      case 'error':
        handleServerError(frame)
        break
      case 'pong':
      case 'welcome':
        break
    }
  }

  function scheduleReconnect(): void {
    if (closed || !listening || reconnectTimer)
      return
    const delay = Math.min(reconnectDelayMs * (2 ** Math.min(reconnectAttempt, 10)), maxReconnectDelayMs)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (closed || !listening || socket)
        return
      void openSocket().catch(() => scheduleReconnect())
    }, delay)
  }

  function handleSocketClosed(ws: WebSocket): void {
    if (ws !== socket)
      return
    if (attempt && attempt.socket === ws && !attempt.settled)
      failAttempt(attempt, new Error('The platform relay socket closed before it was ready.'))
    ready = false
    socket = null
    peers.clear()
    stopHeartbeat()
    if (!closed && listening)
      scheduleReconnect()
  }

  async function sendHello(current: ConnectionAttempt): Promise<void> {
    let token: string
    try {
      token = await options.getToken()
    }
    catch (error) {
      failAttempt(current, new Error(`Could not acquire a platform access token: ${errorMessage(error)}`))
      current.socket.close()
      return
    }
    if (closed || current.socket !== socket || current.settled)
      return
    const sent = sendText(current.socket, {
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'hello',
      token,
      platformId: options.platformId,
      instanceId: options.instanceId,
    })
    if (!sent) {
      failAttempt(current, new Error('The platform relay socket could not send its hello frame.'))
      current.socket.close()
    }
  }

  function openSocket(): Promise<void> {
    if (closed || !listening)
      return Promise.reject(new Error('The WebSocket platform transport is not listening.'))
    if (socket)
      return Promise.reject(new Error('The WebSocket platform transport already has an open socket.'))

    const ws = createSocket(url)
    socket = ws
    return new Promise<void>((resolve, reject) => {
      const current: ConnectionAttempt = {
        socket: ws,
        resolve,
        reject,
        settled: false,
        timer: setTimeout(() => {
          failAttempt(current, new Error(`The platform relay did not accept the connection within ${connectTimeoutMs} ms.`))
          ws.close()
        }, connectTimeoutMs),
      }
      attempt = current
      ws.addEventListener('open', () => {
        void sendHello(current)
      }, { once: true })
      ws.addEventListener('message', (event) => {
        handleMessage(ws, event.data)
      })
      ws.addEventListener('close', () => {
        handleSocketClosed(ws)
      })
      ws.addEventListener('error', () => {
        // The WebSocket close event (or the connect timeout) owns cleanup.
      })
    })
  }

  function listen(newHandler: PlatformWireHandler): Promise<PlatformTransportListener> {
    if (listening)
      return Promise.reject(new Error('This WebSocket platform transport is already listening.'))
    if (closed)
      return Promise.reject(new Error('This WebSocket platform transport is closed.'))

    listening = true
    handler = newHandler
    return openSocket().then(() => ({
      close: async () => {
        if (closed)
          return
        closed = true
        listening = false
        handler = null
        ready = false
        stopHeartbeat()
        if (reconnectTimer) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        if (attempt) {
          failAttempt(attempt, new Error('The WebSocket platform transport was closed before it was ready.'))
        }
        const activeSocket = socket
        socket = null
        peers.clear()
        if (activeSocket) {
          try {
            activeSocket.close(1000, 'platform-transport-closed')
          }
          catch {
            // The local close already invalidated the transport.
          }
        }
        for (const [messageId, request] of pending) {
          clearTimeout(request.timer)
          request.resolve(failure('unavailable', 'The platform transport was closed before a reply arrived.'))
          pending.delete(messageId)
        }
        dedupe.clear()
      },
    }), (error) => {
      listening = false
      handler = null
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      throw error
    })
  }

  function request(targetInstanceId: string, wireRequest: PlatformWireRequest): Promise<PlatformWireReply> {
    if (closed)
      return Promise.resolve(failure('unavailable', 'The WebSocket platform transport is closed.'))
    if (!listening || !ready || !socket)
      return Promise.resolve(failure('unavailable', 'The WebSocket platform transport is not connected to the relay.'))
    if (!targetInstanceId)
      return Promise.resolve(failure('unavailable', 'A WebSocket platform request needs a target instance id.'))
    if (targetInstanceId === options.instanceId)
      return Promise.resolve(failure('unavailable', 'A platform instance cannot send a request to itself.'))
    if (!peers.has(targetInstanceId))
      return Promise.resolve(failure('unavailable', `No WebSocket platform peer "${targetInstanceId}" is connected in this room.`))

    let payload: string
    try {
      payload = superjson.stringify(wireRequest)
    }
    catch (error) {
      return Promise.resolve(failure('unknown', errorMessage(error)))
    }

    let messageId: string
    try {
      messageId = createMessageId()
    }
    catch (error) {
      return Promise.resolve(failure('unknown', errorMessage(error)))
    }

    return new Promise<PlatformWireReply>((resolve) => {
      const activeSocket = socket
      const current: PendingRequest = {
        targetInstanceId,
        messageId,
        payload,
        resolve,
        sentOn: null,
        timer: setTimeout(() => {
          if (pending.delete(messageId))
            resolve(failure('unknown', `No platform reply from "${targetInstanceId}" arrived within ${requestTimeoutMs} ms.`))
        }, requestTimeoutMs),
      }
      pending.set(messageId, current)
      if (!activeSocket) {
        resolvePending(failure('unavailable', 'The WebSocket platform transport disconnected before the request was sent.'), messageId)
        return
      }
      const frame: PlatformRelayRequestFrame = {
        protocol: PLATFORM_RELAY_PROTOCOL,
        type: 'request',
        messageId,
        to: targetInstanceId,
        payload,
      }
      if (sendText(activeSocket, frame))
        current.sentOn = activeSocket
    })
  }

  return {
    listen,
    request,
    listPeerIds() {
      return [...peers]
    },
  }
}
