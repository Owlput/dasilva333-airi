/**
 * Wire contract for the authenticated platform relay. The relay forwards opaque
 * payload strings; the platform transport encodes/decodes them separately.
 */
export const PLATFORM_RELAY_PROTOCOL = 1
export const PLATFORM_ACCESS_AUDIENCE = 'airi-platform'
export const PLATFORM_ACCESS_SCOPE = 'platform.connect'

export type PlatformRelayErrorCode
  = | 'bad-frame'
    | 'unauthorized'
    | 'wrong-platform'
    | 'duplicate-instance'
    | 'unavailable'
    | 'invalid-target'
    | 'too-large'
    | 'protocol-mismatch'
    | 'handshake-timeout'
    | 'heartbeat-timeout'
    | 'internal'

export interface PlatformRelayHelloFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'hello'
  readonly token: string
  readonly platformId: string
  readonly instanceId: string
}

export interface PlatformRelayRequestFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'request'
  readonly messageId: string
  readonly to: string
  readonly payload: string
}

export interface PlatformRelayReplyFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'reply'
  readonly messageId: string
  readonly to: string
  readonly payload: string
}

export interface PlatformRelayRoutedRequestFrame extends PlatformRelayRequestFrame {
  readonly from: string
}

export interface PlatformRelayRoutedReplyFrame extends PlatformRelayReplyFrame {
  readonly from: string
}

export interface PlatformRelayWelcomeFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'welcome'
  readonly instanceId: string
  readonly peers: readonly string[]
}

export interface PlatformRelayPeersFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'peers'
  readonly peers: readonly string[]
}

export interface PlatformRelayErrorFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'error'
  readonly code: PlatformRelayErrorCode
  readonly message: string
  readonly messageId?: string
}

export interface PlatformRelayPingFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'ping'
}

export interface PlatformRelayPongFrame {
  readonly protocol: typeof PLATFORM_RELAY_PROTOCOL
  readonly type: 'pong'
}

export type PlatformRelayClientFrame
  = | PlatformRelayHelloFrame
    | PlatformRelayRequestFrame
    | PlatformRelayReplyFrame
    | PlatformRelayPingFrame

export type PlatformRelayServerFrame
  = | PlatformRelayWelcomeFrame
    | PlatformRelayPeersFrame
    | PlatformRelayRoutedRequestFrame
    | PlatformRelayRoutedReplyFrame
    | PlatformRelayErrorFrame
    | PlatformRelayPongFrame
