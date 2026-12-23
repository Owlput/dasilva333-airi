import type {
  ChannelAnnouncePayload,
  ChannelAuthenticatePayload,
  ChannelConnection,
  ChannelEnvelope,
  ChannelPeer,
  ChannelServer,
  ChannelServerOptions,
} from './types'

import { ChannelControlEvent } from './types'

/**
 * Creates the transport-agnostic server half of a channel.
 *
 * Invariants the core enforces:
 * - an unauthenticated peer receives nothing, ever;
 * - the sender never receives its own envelope;
 * - authentication is serialized with the rest of a peer's traffic, so an
 *   async authenticator cannot be raced by a pipelined announce;
 * - control envelopes are consumed, everything else is dispatched.
 */
export function createChannelServer(options: ChannelServerOptions): ChannelServer {
  const peers = new Map<string, ChannelPeer>()
  const connections = new Map<string, ChannelConnection>()
  const queues = new Map<string, Promise<void>>()
  const clock = options.now ?? Date.now

  function notifyPeers() {
    options.onPeerChange?.([
      ...peers.values(),
    ])
  }

  function sendTo(peerId: string, envelope: ChannelEnvelope) {
    connections.get(peerId)?.send(envelope)
  }

  function sendError(peerId: string, message: string) {
    sendTo(peerId, {
      type: ChannelControlEvent.Error,
      data: { message },
    })
  }

  async function handleAuthenticate(peer: ChannelPeer, envelope: ChannelEnvelope) {
    const payload = (envelope.data ?? {}) as ChannelAuthenticatePayload

    let accepted = false
    try {
      accepted = await options.authenticate({
        peerId: peer.id,
        token: payload.token ?? '',
        caller: payload.caller,
        purpose: payload.purpose,
      })
    }
    catch {
      // A throwing authenticator is a rejection, not a crash.
      accepted = false
    }

    if (!accepted) {
      sendError(peer.id, 'invalid token')
      connections.get(peer.id)?.close?.()
      disconnect(peer.id)
      return
    }

    peer.authenticated = true
    peer.caller = payload.caller
    peer.purpose = payload.purpose
    sendTo(peer.id, {
      type: ChannelControlEvent.Authenticated,
      data: { authenticated: true },
    })
    notifyPeers()
  }

  function handleAnnounce(peer: ChannelPeer, envelope: ChannelEnvelope) {
    const payload = envelope.data as ChannelAnnouncePayload | undefined
    if (!payload?.name || typeof payload.name !== 'string') {
      sendError(peer.id, `the field 'name' must be a non-empty string for event '${ChannelControlEvent.Announce}'`)
      return
    }

    peer.name = payload.name
    peer.index = payload.index
    peer.identity = payload.identity

    const announced: ChannelEnvelope = {
      type: ChannelControlEvent.Announced,
      data: { name: payload.name, index: payload.index, identity: payload.identity },
    }
    for (const [id, other] of peers) {
      if (id === peer.id || !other.authenticated)
        continue
      sendTo(id, announced)
    }

    notifyPeers()
  }

  function handleEvent(peer: ChannelPeer, envelope: ChannelEnvelope) {
    options.onEvent?.(envelope, peer)

    const decision = options.dispatch?.(envelope, peer, peers)
    if (decision?.type === 'drop')
      return

    const targets = decision?.type === 'targets'
      ? new Set(decision.targetIds)
      : undefined
    for (const [id, other] of peers) {
      if (!other.authenticated)
        continue
      if (id === peer.id)
        continue
      if (targets && !targets.has(id))
        continue
      sendTo(id, envelope)
    }
  }

  function disconnect(peerId: string) {
    const existed = peers.delete(peerId)
    connections.delete(peerId)
    queues.delete(peerId)
    if (existed)
      notifyPeers()
  }

  function receive(peerId: string, envelope: ChannelEnvelope): Promise<void> {
    const previous = queues.get(peerId) ?? Promise.resolve()
    const current = previous.then(async () => {
      const peer = peers.get(peerId)
      if (!peer)
        return

      if (envelope.type === ChannelControlEvent.Authenticate) {
        await handleAuthenticate(peer, envelope)
        return
      }

      if (!peer.authenticated) {
        sendError(peerId, 'not authenticated')
        return
      }

      if (envelope.type === ChannelControlEvent.Announce) {
        handleAnnounce(peer, envelope)
        return
      }

      handleEvent(peer, envelope)
    })

    // Keep the chain alive after a failed handler without swallowing the
    // caller's ability to observe the failure on the returned promise.
    queues.set(peerId, current.catch(() => {}))
    return current
  }

  function connect(connection: ChannelConnection) {
    if (peers.has(connection.id))
      return

    connections.set(connection.id, connection)
    peers.set(connection.id, {
      id: connection.id,
      authenticated: false,
      connectedAt: clock(),
    })
    notifyPeers()
  }

  function broadcast(envelope: ChannelEnvelope, { except }: { except?: string } = {}) {
    for (const [id, peer] of peers) {
      if (!peer.authenticated || id === except)
        continue
      sendTo(id, envelope)
    }
  }

  function closeAll() {
    for (const connection of connections.values())
      connection.close?.()
    peers.clear()
    connections.clear()
    queues.clear()
    notifyPeers()
  }

  return {
    broadcast,
    closeAll,
    connect,
    disconnect,
    getPeers: () => [
      ...peers.values(),
    ],
    receive,
  }
}
