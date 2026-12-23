// §9.1 — the hub listens on a local WebSocket endpoint; §2 goal 3 — transport
// agnosticism means the hub core (bridge.mjs) never sees a socket, only a
// connection abstraction. This file adapts `ws` sockets to that shape. Token
// policy and connection security stay with the auth SDK / channel server,
// outside the platform contract (§9.1) — hence absent here by design.

import { WebSocket, WebSocketServer } from 'ws'

let connectionSeq = 0

/** Normalize any `ws` socket (client or server side) to the hub connection shape. */
export function wrapSocket(socket) {
  const id = `conn-${(connectionSeq += 1)}`
  const open = socket.readyState === WebSocket.OPEN
  const outboundQueue = open
    ? []
    : []
  const messageHandlers = []
  const closeHandlers = []
  const openHandlers = []

  if (!open) {
    socket.once('open', () => {
      for (const msg of outboundQueue.splice(0)) {
        socket.send(JSON.stringify(msg))
      }
      for (const handler of openHandlers.splice(0)) {
        handler()
      }
    })
  }
  socket.on('message', (raw) => {
    let parsed
    try {
      parsed = JSON.parse(raw.toString('utf-8'))
    }
    catch {
      return
    }
    for (const handler of messageHandlers) {
      handler(parsed)
    }
  })
  socket.on('close', () => {
    for (const handler of closeHandlers) {
      handler()
    }
  })
  socket.on('error', () => {
    /* lifecycle errors surface through close; the hub treats it as disconnected (§7.2) */
  })

  return {
    id,
    send(message) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message))
      }
      else if (socket.readyState === WebSocket.CONNECTING) {
        outboundQueue.push(message)
      }
    },
    onMessage(handler) {
      messageHandlers.push(handler)
    },
    // §9.3 — backoff clients must distinguish OPEN from CONNECTING: the
    // failure counter resets on an established connection, not on dial.
    onOpen(handler) {
      if (socket.readyState === WebSocket.OPEN) {
        handler()
      }
      else {
        openHandlers.push(handler)
      }
    },
    onClose(handler) {
      closeHandlers.push(handler)
    },
    close(code = 1000, reason = '') {
      try {
        socket.close(code, reason)
      }
      catch {
        /* already closed */
      }
    },
  }
}

/** Native/desktop side: serve the hub endpoint. Returns the bound port. */
export function startWebSocketHub({ port = 0, host = '127.0.0.1', onConnection }) {
  const server = new WebSocketServer({ port, host })
  server.on('connection', (socket) => {
    onConnection(wrapSocket(socket))
  })
  // §9.3 hygiene: bind is async — consumers must await `ready` before
  // publishing the URL (ephemeral ports look like `:0` until listening).
  const ready = new Promise((resolve) => {
    if (server.listening) {
      resolve()
    }
    else {
      server.once('listening', resolve)
    }
  })
  return {
    ready,
    get port() {
      const address = server.address()
      return typeof address === 'object' && address
        ? address.port
        : port
    },
    get url() {
      const address = server.address()
      if (!address) {
        throw new Error('hub is not listening yet — await hub.ready()')
      }
      return `ws://${host}:${address.port}`
    },
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

/** Bridge side: a peer connecting out (§9.3 — clients are not recreated in a loop). */
export function connectPeerSocket(url) {
  return wrapSocket(new WebSocket(url))
}
