import type {
  PlatformRelayClientFrame,
  PlatformRelayErrorCode,
  PlatformRelayErrorFrame,
  PlatformRelayHelloFrame,
  PlatformRelayPeersFrame,
  PlatformRelayPongFrame,
  PlatformRelayRoutedReplyFrame,
  PlatformRelayRoutedRequestFrame,
  PlatformRelayServerFrame,
  PlatformRelayWelcomeFrame,
} from '@proj-airi/server-shared/types'

import type { PlatformAccessPrincipal, PlatformTokenVerificationResult } from './verifier'

import { PLATFORM_RELAY_PROTOCOL } from '@proj-airi/server-shared/types'

const DEFAULT_MAX_FRAME_CHARACTERS = 2_000_000
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000
const DEFAULT_PEER_TIMEOUT_MS = 45_000
const ID_PATTERN = /^[A-Z0-9][\w.:@-]{0,127}$/i

const CLOSE_POLICY = 1008
const CLOSE_GOING_AWAY = 1001
const CLOSE_UNAUTHORIZED = 4401
const CLOSE_DUPLICATE_INSTANCE = 4409
const CLOSE_TIMEOUT = 4408

export interface PlatformRelaySocket {
  readonly send: (data: string) => void
  readonly close: (code?: number, reason?: string) => void
}

export interface PlatformRelayConnection {
  /** Feed one inbound WebSocket message. Invalid frames never throw. */
  readonly receive: (data: unknown) => void
  /** Clean up after the WebSocket has closed. Does not close the socket again. */
  readonly close: () => void
}

export interface PlatformRelayServerOptions {
  readonly verifyToken: (token: string) => Promise<PlatformTokenVerificationResult>
  readonly now?: () => number
  readonly maxFrameCharacters?: number
  readonly handshakeTimeoutMs?: number
  readonly heartbeatIntervalMs?: number
  readonly peerTimeoutMs?: number
}

export interface PlatformRelayServer {
  readonly attach: (socket: PlatformRelaySocket) => PlatformRelayConnection
  /** Close every connection and release the heartbeat timer. */
  readonly close: () => void
  /** Expire stale connections now. Exposed for deterministic lifecycle tests. */
  readonly sweep: () => void
}

interface Connection {
  readonly socket: PlatformRelaySocket
  readonly attachedAt: number
  lastSeenAt: number
  closed: boolean
  ready: boolean
  handshaking: boolean
  principal: PlatformAccessPrincipal | null
  roomKey: string | null
  instanceId: string | null
  room: Room | null
}

interface Room {
  readonly key: string
  readonly peers: Map<string, Connection>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

function roomKeyFor(principal: PlatformAccessPrincipal): string {
  return JSON.stringify([principal.issuer, principal.userId, principal.platformId])
}

function parseClientFrame(raw: string): PlatformRelayClientFrame | null {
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
    case 'hello':
      if (typeof value.token !== 'string'
        || typeof value.platformId !== 'string'
        || !isId(value.instanceId)) {
        return null
      }
      return {
        protocol: PLATFORM_RELAY_PROTOCOL,
        type: 'hello',
        token: value.token,
        platformId: value.platformId,
        instanceId: value.instanceId,
      } satisfies PlatformRelayHelloFrame

    case 'request':
    case 'reply':
      if (!isId(value.messageId) || !isId(value.to) || typeof value.payload !== 'string')
        return null
      return value.type === 'request'
        ? {
            protocol: PLATFORM_RELAY_PROTOCOL,
            type: 'request',
            messageId: value.messageId,
            to: value.to,
            payload: value.payload,
          }
        : {
            protocol: PLATFORM_RELAY_PROTOCOL,
            type: 'reply',
            messageId: value.messageId,
            to: value.to,
            payload: value.payload,
          }

    case 'ping':
      return { protocol: PLATFORM_RELAY_PROTOCOL, type: 'ping' }

    default:
      return null
  }
}

function sendFrame(connection: Connection, frame: PlatformRelayServerFrame): boolean {
  if (connection.closed)
    return false
  try {
    connection.socket.send(JSON.stringify(frame))
    return true
  }
  catch {
    return false
  }
}

/**
 * Authenticated, room-scoped relay for platform WebSocket peers. It owns
 * connection presence and routing only. Platform membership, grants, and
 * request deduplication remain in the desktop master and the platform transport.
 */
export function createPlatformRelayServer(options: PlatformRelayServerOptions): PlatformRelayServer {
  const now = options.now ?? Date.now
  const maxFrameCharacters = options.maxFrameCharacters ?? DEFAULT_MAX_FRAME_CHARACTERS
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS
  const peerTimeoutMs = options.peerTimeoutMs ?? DEFAULT_PEER_TIMEOUT_MS

  if (maxFrameCharacters <= 0 || !Number.isFinite(maxFrameCharacters))
    throw new RangeError('maxFrameCharacters must be a positive finite number.')
  if (heartbeatIntervalMs <= 0 || !Number.isFinite(heartbeatIntervalMs))
    throw new RangeError('heartbeatIntervalMs must be a positive finite number.')
  if (peerTimeoutMs <= 0 || !Number.isFinite(peerTimeoutMs))
    throw new RangeError('peerTimeoutMs must be a positive finite number.')
  if (handshakeTimeoutMs <= 0 || !Number.isFinite(handshakeTimeoutMs))
    throw new RangeError('handshakeTimeoutMs must be a positive finite number.')

  const rooms = new Map<string, Room>()
  const connections = new Set<Connection>()
  let closed = false
  let timer: ReturnType<typeof setInterval> | null = null

  function sendError(connection: Connection, code: PlatformRelayErrorCode, message: string, messageId?: string): void {
    const frame: PlatformRelayErrorFrame = {
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'error',
      code,
      message,
      ...(messageId ? { messageId } : {}),
    }
    sendFrame(connection, frame)
  }

  function removeConnection(connection: Connection): void {
    if (connection.closed)
      return
    connection.closed = true
    connections.delete(connection)
    const { room, instanceId } = connection
    connection.ready = false
    connection.room = null
    connection.instanceId = null
    if (room && instanceId && room.peers.get(instanceId) === connection) {
      room.peers.delete(instanceId)
      if (room.peers.size === 0)
        rooms.delete(room.key)
      else
        broadcastPeers(room)
    }
  }

  function closeConnection(connection: Connection, code: number, reason: string): void {
    if (connection.closed)
      return
    removeConnection(connection)
    try {
      connection.socket.close(code, reason)
    }
    catch {
      // The connection is already removed locally.
    }
  }

  function peersExcept(connection: Connection): string[] {
    if (!connection.room)
      return []
    return [...connection.room.peers.keys()].filter(id => id !== connection.instanceId).sort()
  }

  function broadcastPeers(room: Room, except?: Connection): void {
    if (closed)
      return
    for (const peer of room.peers.values()) {
      if (peer === except)
        continue
      const frame: PlatformRelayPeersFrame = {
        protocol: PLATFORM_RELAY_PROTOCOL,
        type: 'peers',
        peers: [...room.peers.keys()].filter(id => id !== peer.instanceId).sort(),
      }
      sendFrame(peer, frame)
    }
  }

  async function completeHandshake(connection: Connection, hello: PlatformRelayHelloFrame): Promise<void> {
    if (connection.closed)
      return
    if (hello.token.length > 16_384) {
      sendError(connection, 'unauthorized', 'The platform access token is not valid.')
      closeConnection(connection, CLOSE_UNAUTHORIZED, 'unauthorized')
      return
    }

    let verification: PlatformTokenVerificationResult
    try {
      verification = await options.verifyToken(hello.token)
    }
    catch {
      verification = { ok: false, code: 'invalid' }
    }
    if (connection.closed)
      return
    if (!verification.ok) {
      sendError(connection, 'unauthorized', 'The platform access token is not valid.')
      closeConnection(connection, CLOSE_UNAUTHORIZED, 'unauthorized')
      return
    }

    const { principal } = verification
    if (principal.platformId !== hello.platformId) {
      sendError(connection, 'wrong-platform', 'The platform access token is for another platform.')
      closeConnection(connection, CLOSE_POLICY, 'wrong-platform')
      return
    }

    const roomKey = roomKeyFor(principal)
    let room = rooms.get(roomKey)
    if (!room) {
      room = { key: roomKey, peers: new Map() }
      rooms.set(roomKey, room)
    }
    if (room.peers.has(hello.instanceId)) {
      sendError(connection, 'duplicate-instance', 'Another connection already owns this instance id.')
      closeConnection(connection, CLOSE_DUPLICATE_INSTANCE, 'duplicate-instance')
      return
    }
    if (connection.closed)
      return

    connection.principal = principal
    connection.room = room
    connection.roomKey = roomKey
    connection.instanceId = hello.instanceId
    room.peers.set(hello.instanceId, connection)
    connection.ready = true

    const welcome: PlatformRelayWelcomeFrame = {
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'welcome',
      instanceId: hello.instanceId,
      peers: peersExcept(connection),
    }
    sendFrame(connection, welcome)
    broadcastPeers(room, connection)
  }

  function routeFrame(connection: Connection, frame: PlatformRelayClientFrame): void {
    if (!connection.ready || !connection.room || !connection.instanceId) {
      sendError(connection, 'bad-frame', 'A platform connection must complete the hello handshake first.')
      closeConnection(connection, CLOSE_POLICY, 'handshake-required')
      return
    }

    if (frame.type === 'hello') {
      sendError(connection, 'bad-frame', 'The platform connection has already completed its handshake.')
      closeConnection(connection, CLOSE_POLICY, 'duplicate-hello')
      return
    }
    if (frame.type === 'ping') {
      sendFrame(connection, { protocol: PLATFORM_RELAY_PROTOCOL, type: 'pong' } satisfies PlatformRelayPongFrame)
      return
    }
    if (frame.to === connection.instanceId) {
      sendError(connection, 'invalid-target', 'A platform connection cannot route a frame to itself.', frame.messageId)
      return
    }

    const target = connection.room.peers.get(frame.to)
    if (!target || !target.ready) {
      sendError(connection, 'unavailable', `No ready platform peer "${frame.to}" is connected in this room.`, frame.messageId)
      return
    }

    const routed: PlatformRelayRoutedRequestFrame | PlatformRelayRoutedReplyFrame = frame.type === 'request'
      ? {
          protocol: PLATFORM_RELAY_PROTOCOL,
          type: 'request',
          from: connection.instanceId,
          to: frame.to,
          messageId: frame.messageId,
          payload: frame.payload,
        }
      : {
          protocol: PLATFORM_RELAY_PROTOCOL,
          type: 'reply',
          from: connection.instanceId,
          to: frame.to,
          messageId: frame.messageId,
          payload: frame.payload,
        }
    if (!sendFrame(target, routed)) {
      removeConnection(target)
      try {
        target.socket.close(1011, 'send-failed')
      }
      catch {}
      if (frame.type === 'request')
        sendError(connection, 'unavailable', `Platform peer "${frame.to}" disconnected before it could receive the request.`, frame.messageId)
    }
  }

  function receive(connection: Connection, data: unknown): void {
    if (connection.closed || closed)
      return
    connection.lastSeenAt = now()

    if (typeof data !== 'string') {
      sendError(connection, 'bad-frame', 'Platform relay frames must be text frames.')
      return
    }
    if (data.length > maxFrameCharacters) {
      sendError(connection, 'too-large', 'The platform relay frame is too large.')
      closeConnection(connection, CLOSE_POLICY, 'frame-too-large')
      return
    }

    const frame = parseClientFrame(data)
    if (!frame) {
      sendError(connection, 'bad-frame', 'The platform relay frame is invalid.')
      if (!connection.ready)
        closeConnection(connection, CLOSE_POLICY, 'bad-frame')
      return
    }

    if (!connection.ready) {
      if (frame.type !== 'hello') {
        sendError(connection, 'bad-frame', 'The first platform relay frame must be hello.')
        closeConnection(connection, CLOSE_POLICY, 'handshake-required')
        return
      }
      if (connection.handshaking) {
        sendError(connection, 'bad-frame', 'The platform relay handshake is already in progress.')
        closeConnection(connection, CLOSE_POLICY, 'handshake-in-progress')
        return
      }
      connection.handshaking = true
      void completeHandshake(connection, frame).finally(() => {
        connection.handshaking = false
      })
      return
    }

    routeFrame(connection, frame)
  }

  function sweep(): void {
    if (closed)
      return
    const current = now()
    for (const connection of [...connections]) {
      if (!connection.ready && current - connection.attachedAt > handshakeTimeoutMs) {
        sendError(connection, 'handshake-timeout', 'The platform relay handshake timed out.')
        closeConnection(connection, CLOSE_TIMEOUT, 'handshake-timeout')
      }
      else if (connection.ready && current - connection.lastSeenAt > peerTimeoutMs) {
        sendError(connection, 'heartbeat-timeout', 'The platform relay peer stopped sending heartbeats.')
        closeConnection(connection, CLOSE_TIMEOUT, 'heartbeat-timeout')
      }
    }
  }

  if (typeof setInterval === 'function') {
    timer = setInterval(sweep, heartbeatIntervalMs)
    timer.unref?.()
  }

  return {
    attach(socket) {
      const connection: Connection = {
        socket,
        attachedAt: now(),
        lastSeenAt: now(),
        closed: false,
        ready: false,
        handshaking: false,
        principal: null,
        roomKey: null,
        instanceId: null,
        room: null,
      }
      if (closed) {
        try {
          socket.close(CLOSE_GOING_AWAY, 'relay-closed')
        }
        catch {}
      }
      else {
        connections.add(connection)
      }

      return {
        receive(data) {
          receive(connection, data)
        },
        close() {
          removeConnection(connection)
        },
      }
    },
    close() {
      if (closed)
        return
      closed = true
      if (timer)
        clearInterval(timer)
      timer = null
      for (const connection of [...connections]) {
        removeConnection(connection)
        try {
          connection.socket.close(CLOSE_GOING_AWAY, 'relay-closed')
        }
        catch {}
      }
      rooms.clear()
    },
    sweep,
  }
}
