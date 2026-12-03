import type {
  ChannelClientTransport,
  ChannelEnvelope,
  ChannelServer,
} from './types'

let peerSequence = 0

/**
 * A fully in-memory transport: no sockets, no timers, no serialization.
 *
 * It exists so the channel core can be exercised end to end — and so a host or
 * client can be tested without standing up a gateway. `send` returns the
 * server's delivery promise, which makes tests deterministic instead of racing
 * a microtask queue.
 */
export function createInMemoryChannel(server: ChannelServer): {
  createClientTransport: () => ChannelClientTransport
} {
  return {
    createClientTransport(): ChannelClientTransport {
      const id = `memory-peer-${++peerSequence}`
      const openHandlers: Array<() => void> = []
      const messageHandlers: Array<(envelope: ChannelEnvelope) => void> = []
      const closeHandlers: Array<() => void> = []
      let opened = false
      let closed = false

      const transport: ChannelClientTransport = {
        async connect() {
          if (opened || closed)
            return
          opened = true
          server.connect({
            id,
            send: (envelope) => {
              if (closed)
                return
              for (const handler of messageHandlers)
                handler(envelope)
            },
            close: () => transport.close(),
          })
          for (const handler of openHandlers)
            handler()
        },
        async send(envelope) {
          if (!opened || closed)
            return
          await server.receive(id, envelope)
        },
        close() {
          if (closed)
            return
          closed = true
          opened = false
          server.disconnect(id)
          for (const handler of closeHandlers)
            handler()
        },
        onClose(handler) {
          closeHandlers.push(handler)
        },
        onMessage(handler) {
          messageHandlers.push(handler)
        },
        onOpen(handler) {
          openHandlers.push(handler)
        },
      }

      return transport
    },
  }
}
