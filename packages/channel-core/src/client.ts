import type {
  ChannelClient,
  ChannelClientOptions,
  ChannelEnvelope,
} from './types'

import { ChannelControlEvent } from './types'

/**
 * Creates the transport-agnostic client half of a channel.
 *
 * Behaviour: connect → authenticate (when a token exists) → announce → relay.
 * Reconnection, heartbeats and framing belong to the transport and the caller;
 * this core only owns the handshake and listener bookkeeping.
 */
export function createChannelClient(options: ChannelClientOptions): ChannelClient {
  const listeners = new Map<string, Set<(envelope: ChannelEnvelope) => void>>()
  const authWaiters = new Set<() => void>()
  const identity = options.identity ?? {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'plugin' as const,
    plugin: { id: options.name },
  }
  let opened = false
  let authenticated = false

  function emit(envelope: ChannelEnvelope) {
    const handlers = listeners.get(envelope.type)
    if (!handlers)
      return
    for (const handler of handlers)
      handler(envelope)
  }

  function announce() {
    return options.transport.send({
      type: ChannelControlEvent.Announce,
      data: {
        name: options.name,
        identity,
      },
    })
  }

  function authenticate() {
    if (!options.token) {
      void announce()
      return
    }

    void options.transport.send({
      type: ChannelControlEvent.Authenticate,
      data: {
        token: options.token,
        caller: options.caller,
        purpose: options.purpose,
      },
    })
  }

  options.transport.onOpen(() => {
    opened = true
    authenticate()
  })

  options.transport.onClose(() => {
    opened = false
    authenticated = false
  })

  options.transport.onMessage(async (envelope) => {
    if (envelope.type === ChannelControlEvent.Authenticated) {
      // Announce before flipping `authenticated` or releasing waiters: callers
      // rely on "authenticated" meaning the server also knows our name.
      await announce()
      authenticated = true
      for (const resolve of authWaiters)
        resolve()
      authWaiters.clear()
    }

    emit(envelope)
  })

  const client: ChannelClient = {
    get authenticated() {
      return authenticated
    },
    async connect() {
      await options.transport.connect()
    },
    close() {
      options.transport.close()
    },
    onEvent(type, handler) {
      let handlers = listeners.get(type)
      if (!handlers) {
        handlers = new Set()
        listeners.set(type, handlers)
      }
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    async send(envelope) {
      if (!opened)
        return
      await options.transport.send(envelope)
    },
    waitForAuthentication() {
      if (authenticated)
        return Promise.resolve()
      return new Promise<void>((resolve) => {
        authWaiters.add(resolve)
      })
    },
  }

  if (options.autoConnect !== false)
    void client.connect()

  return client
}
