import type { AnnounceV1, BridgeConn, BridgeFrame } from '@proj-airi/plugin-sdk/plugin-host'
import type { HubPeerConn, RouteMiddleware } from '@proj-airi/server-runtime'

/**
 * §9 bridge adapter — glue between the 6121 channel hub (server-runtime) and
 * the platform's bridge hub (`PluginHost` bridge layer in @proj-airi/plugin-sdk).
 *
 * Division of labour (§9.1): the channel hub owns tokens and establishment;
 * this file only TRANSLATES. Every hub peer gets a `BridgeConn` view (frames ↔
 * wire events) handed to `platform.attachPeer`, plus a routing middleware that
 * enforces the platform's delivery verdict on the hub's relay path (§7.2:
 * disable cuts externally, never cooperatively).
 *
 * Legacy peers (§10.4): a `module:announce` WITHOUT `data.manifest` is the old
 * transport handshake — it is never forwarded, so plain companions (pocket,
 * vscode, stage-mate) stay invisible to the platform and their relay is
 * untouched.
 */

// NOTICE: wire event names and metadata source mirror
// @proj-airi/plugin-protocol/types (pluginAnnounceOk / pluginAnnounceFail /
// pluginSdkFrame; WebSocketEventSource.StageTamagotchi). String literals here
// keep the app off direct plugin-protocol imports; the protocol types are the
// source of truth for these spellings.
const WIRE_MODULE_ANNOUNCE = 'module:announce'
const WIRE_PLUGIN_ANNOUNCE_OK = 'plugin:announce:ok'
const WIRE_PLUGIN_ANNOUNCE_FAIL = 'plugin:announce:fail'
const WIRE_PLUGIN_SDK = 'plugin:sdk'
const BRIDGE_SOURCE_ID = 'proj-airi:stage-tamagotchi'

/** Structural view of the platform methods this adapter needs. */
export interface HubBridgePlatform {
  attachPeer: (conn: BridgeConn, options?: { established?: boolean }) => { establish: () => void }
  bridgeDeliveryAllowed: (connId: string) => boolean | null
}

export interface HubServerChannelLike {
  onPeerConnection: (callback: (conn: HubPeerConn) => void) => () => void
  addRoutingMiddleware: (middleware: RouteMiddleware) => () => void
}

function bridgeReplySource() {
  return {
    kind: 'plugin' as const,
    // The hub's own metadata shape (see createServerEventMetadata in
    // server-runtime): instance id + backing plugin identity.
    plugin: { id: BRIDGE_SOURCE_ID },
    id: 'plugin-bridge',
  }
}

/**
 * Platform frame → hub wire event. Frames the bridge hub never sends inbound
 * (`ping`) fall through to undefined and are dropped.
 */
function toWireEvent(frame: BridgeFrame | Record<string, unknown>): { type: string, data: Record<string, unknown> } | undefined {
  const t = (frame as { t?: string }).t
  if (t === 'announce:ok') {
    return { type: WIRE_PLUGIN_ANNOUNCE_OK, data: { unfulfilled: (frame as { unfulfilled?: string[] }).unfulfilled ?? [] } }
  }
  if (t === 'announce:fail') {
    const fail = frame as { status?: string, reasons?: string[] }
    return { type: WIRE_PLUGIN_ANNOUNCE_FAIL, data: { status: fail.status ?? 'invalid', reasons: fail.reasons ?? [] } }
  }
  if (t === 'sdk') {
    const sdk = frame as { key?: string, msg?: unknown }
    return { type: WIRE_PLUGIN_SDK, data: { key: sdk.key ?? '', msg: sdk.msg } }
  }
}

/** Hub wire event → platform frame, or undefined when not bridge traffic. */
function toBridgeFrame(event: { type: string, data?: unknown }): BridgeFrame | undefined {
  if (event.type === WIRE_MODULE_ANNOUNCE) {
    const data = event.data as { manifest?: AnnounceV1 } | undefined
    // The legacy-vs-bridge fork (§10.4): no manifest, no platform record.
    if (!data?.manifest) {
      return undefined
    }
    return { t: 'announce', manifest: data.manifest }
  }
  if (event.type === WIRE_PLUGIN_SDK) {
    const data = event.data as { key?: string, msg?: unknown } | undefined
    if (!data || typeof data.key !== 'string') {
      return undefined
    }
    return { t: 'sdk', key: data.key, msg: data.msg }
  }
}

export function createHubBridge(platform: HubBridgePlatform, serverChannel: HubServerChannelLike) {
  const detachPeerListeners: Array<() => void> = []

  const offConnections = serverChannel.onPeerConnection((hubConn) => {
    const conn: BridgeConn = {
      id: hubConn.id,
      send: (frame) => {
        const wire = toWireEvent(frame)
        if (!wire) {
          return
        }
        try {
          hubConn.send({
            type: wire.type,
            data: wire.data as Record<string, unknown>,
            metadata: { event: { id: cryptoRandomId() }, source: bridgeReplySource() },
          } as Parameters<HubPeerConn['send']>[0])
        }
        catch {
          // Peer vanished between the verdict and the write; the hub's close
          // dispatch tears the session down regardless.
        }
      },
      onMessage: cb => hubConn.onMessage((event) => {
        const frame = toBridgeFrame(event as { type: string, data?: unknown })
        if (frame) {
          cb(frame as Record<string, unknown>)
        }
      }),
      onClose: cb => hubConn.onClose(cb),
      close: () => hubConn.close(),
    }

    // §9.1: the transport reports its own establishment outcome; the platform
    // never sees the token itself.
    const link = platform.attachPeer(conn, { established: hubConn.authenticated })
    detachPeerListeners.push(hubConn.onAuthenticated(() => link.establish()))
  })

  const offGate = serverChannel.addRoutingMiddleware((context) => {
    // null = transport-only peer (never platform-recorded) → hub default relay.
    // false = bridge peer whose delivery is gated off (disabled/invalid/never
    // announced) → the cut is enforced HERE, on the relay path, not inside
    // the plugin (§7.2).
    if (platform.bridgeDeliveryAllowed(context.fromPeer.peer.id) === false) {
      return { type: 'drop' }
    }
  })

  return {
    detach() {
      offGate()
      offConnections()
      for (const off of detachPeerListeners.splice(0)) {
        off()
      }
    },
  }
}

function cryptoRandomId(): string {
  // Main process (Node) always has webcrypto; the hub only needs uniqueness.
  return globalThis.crypto.randomUUID()
}
