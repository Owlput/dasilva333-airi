import type { PlatformRelayServer } from '@proj-airi/server-runtime/platform'

import { upgradeWebSocket } from '@hono/node-server'

export function createPlatformWebSocketRoute(relay: PlatformRelayServer) {
  return upgradeWebSocket(() => {
    let connection: ReturnType<PlatformRelayServer['attach']> | undefined

    return {
      onOpen(_event, ws) {
        connection = relay.attach({
          send: data => ws.send(data),
          close: (code, reason) => ws.close(code, reason),
        })
      },
      onMessage(event) {
        connection?.receive(event.data)
      },
      onClose() {
        connection?.close()
        connection = undefined
      },
      onError() {
        connection?.close()
        connection = undefined
      },
    }
  })
}
