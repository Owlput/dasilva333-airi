/**
 * Transport-agnostic channel primitives.
 *
 * Nothing in this module knows about WebSockets, HTTP, Node or the DOM. A
 * transport (WebSocket, in-memory, IPC) supplies connections and moves
 * envelopes; the channel core owns authentication, identity and delivery.
 */

/**
 * The unit the channel carries. `data` is opaque to the core: only the
 * authenticator and the dispatcher may inspect it.
 */
export interface ChannelEnvelope<TData = unknown> {
  type: string
  data: TData
  metadata?: ChannelMetadata
}

export interface ChannelMetadata {
  source?: ChannelSource
  event?: ChannelEventRef
}

/**
 * Client-declared origin of an envelope. Shaped like the long-standing
 * protocol `MetadataEventSource`, but without any transport assumptions.
 */
export interface ChannelSource {
  kind: 'plugin' | 'server'
  id: string
  plugin?: {
    id: string
    version?: string
  }
  labels?: Record<string, string>
}

export interface ChannelEventRef {
  id: string
  parentId?: string
}

/** Control envelopes the channel itself consumes or emits. */
export const ChannelControlEvent = {
  Authenticate: 'module:authenticate',
  Authenticated: 'module:authenticated',
  Announce: 'module:announce',
  Announced: 'module:announced',
  Error: 'error',
} as const

export type ChannelControlEventType = typeof ChannelControlEvent[keyof typeof ChannelControlEvent]

export interface ChannelAuthenticatePayload {
  token?: string
  caller?: string
  purpose?: string
}

export interface ChannelAuthenticatedPayload {
  authenticated: boolean
}

export interface ChannelAnnouncePayload {
  name: string
  index?: number
  identity?: ChannelSource
}

export interface ChannelAnnouncedPayload {
  name: string
  index?: number
  identity?: ChannelSource
}

export interface ChannelErrorPayload {
  message: string
}

/**
 * Facts the channel exposes to the authenticator. Deliberately transport-free:
 * an HTTP origin, a remote address or a TLS flag belongs to the adapter that
 * decided to expose them, not to the channel contract.
 */
export interface ChannelAuthRequest {
  peerId: string
  token: string
  caller?: string
  purpose?: string
}

export type ChannelAuthenticator = (request: ChannelAuthRequest) => boolean | Promise<boolean>

/**
 * A live connection supplied by a transport. The core never owns sockets, so
 * `close` may be omitted by transports that cannot force a close.
 */
export interface ChannelConnection {
  id: string
  send: (envelope: ChannelEnvelope) => void
  close?: () => void
}

export interface ChannelPeer {
  id: string
  authenticated: boolean
  caller?: string
  purpose?: string
  name?: string
  index?: number
  identity?: ChannelSource
  connectedAt: number
}

/**
 * Where an envelope goes. Returning `undefined` means "broadcast to every
 * authenticated peer except the sender", which is the default.
 */
export type ChannelDispatchDecision
  = | { type: 'broadcast' }
    | { type: 'drop' }
    | { type: 'targets', targetIds: Iterable<string> }

export type ChannelDispatcher = (
  envelope: ChannelEnvelope,
  from: ChannelPeer,
  peers: ReadonlyMap<string, ChannelPeer>,
) => ChannelDispatchDecision | undefined

export interface ChannelServerOptions {
  /** Decides whether a connection becomes authenticated. */
  authenticate: ChannelAuthenticator
  /** Overrides default fan-out. */
  dispatch?: ChannelDispatcher
  /** Peer list changed (connect, authenticate, announce, disconnect). */
  onPeerChange?: (peers: readonly ChannelPeer[]) => void
  /** Called for every authenticated, non-control envelope before delivery. */
  onEvent?: (envelope: ChannelEnvelope, from: ChannelPeer) => void
  /** Injectable clock. Defaults to `Date.now`. */
  now?: () => number
}

export interface ChannelServer {
  /** Register a newly opened transport connection. */
  connect: (connection: ChannelConnection) => void
  /**
   * Feed an inbound envelope. Serialized per peer, so a client that pipelines
   * messages cannot race its own authentication.
   */
  receive: (peerId: string, envelope: ChannelEnvelope) => Promise<void>
  disconnect: (peerId: string) => void
  /** Server-initiated send to every authenticated peer, minus `except`. */
  broadcast: (envelope: ChannelEnvelope, options?: { except?: string }) => void
  getPeers: () => readonly ChannelPeer[]
  closeAll: () => void
}

/**
 * The client side of a transport. `send` may be asynchronous so an in-memory
 * transport can surface delivery without pretending to be a socket.
 */
export interface ChannelClientTransport {
  connect: () => void | Promise<void>
  send: (envelope: ChannelEnvelope) => void | Promise<void>
  close: () => void
  onOpen: (handler: () => void) => void
  onMessage: (handler: (envelope: ChannelEnvelope) => void) => void
  onClose: (handler: () => void) => void
}

export interface ChannelClientOptions {
  transport: ChannelClientTransport
  token?: string
  name: string
  identity?: ChannelSource
  caller?: string
  purpose?: string
  /** Connect as soon as the client is created. Defaults to `true`. */
  autoConnect?: boolean
}

export interface ChannelClient {
  readonly authenticated: boolean
  connect: () => Promise<void>
  close: () => void
  send: (envelope: ChannelEnvelope) => Promise<void>
  /** Returns an unsubscribe function. */
  onEvent: (type: string, handler: (envelope: ChannelEnvelope) => void) => () => void
  /** Resolves once authenticated *and* announced. */
  waitForAuthentication: () => Promise<void>
}
