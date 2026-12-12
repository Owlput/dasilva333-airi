import type { MetadataEventSource, WebSocketEvent } from '@proj-airi/server-shared/types'

/**
 * The peer-connection surface handed to `AppOptions.connections.onOpen`.
 * It is the seam platform layers (e.g. the plugin bridge hub, §9 of
 * docs/design-plugin-architecture.md) attach to: per-peer inbound events after
 * the transport's own authentication, replies, close, and the auth-established
 * signal. The hub keeps owning token policy and relay — this exposes them, it
 * interprets nothing.
 */
export interface HubPeerConn {
  id: string
  /** Announced module name ('' before announce). */
  name: string
  /** Last-seen event metadata source identity. */
  identity?: MetadataEventSource
  authenticated: boolean
  send: (event: WebSocketEvent<Record<string, unknown>> | string) => void
  close: () => void
  /** Inbound events, dispatched after the hub's authentication gate. */
  onMessage: (listener: (event: WebSocketEvent) => void) => () => void
  /** Fired once, when `module:authenticate` is accepted (§9.1 established session). */
  onAuthenticated: (listener: () => void) => () => void
  onClose: (listener: () => void) => () => void
}

export interface Peer {
  /**
   * Unique random [uuid v4](https://developer.mozilla.org/en-US/docs/Glossary/UUID) identifier for the peer.
   */
  get id(): string
  send: (data: unknown, options?: {
    compress?: boolean
  }) => number | void | undefined
  close?: () => void
  /**
   * WebSocket lifecycle state (mirrors WebSocket.readyState)
   */
  readyState?: number
}

export interface NamedPeer {
  name: string
  index?: number
  peer: Peer
}

export enum WebSocketReadyState {
  CONNECTING = 0,
  OPEN = 1,
  CLOSING = 2,
  CLOSED = 3,
}

export interface AuthenticatedPeer extends NamedPeer {
  authenticated: boolean
  caller?: string
  purpose?: string
  /** Browser-supplied `Origin` header, when the client sent one. */
  origin?: string
  identity?: MetadataEventSource
  lastHeartbeatAt?: number
  healthy?: boolean
  missedHeartbeats?: number
}
