/**
 * Internal test infrastructure shared by the bridge unit suite and the §10.1
 * conformance suites. NOT exported from the package: fixture transports do
 * not belong on the public surface.
 */

import { createProviderPluginRegistry } from './provider-plugin'
import { installBridgeProviders, PROVIDERS_BRIDGE_API } from './provider-plugin-bridge'

export type Handler = (msg: unknown) => void
export type Peer = (msg: Record<string, unknown>, respond: (reply: Record<string, unknown>) => void, push: (frame: Record<string, unknown>) => void) => void

export interface RemoteProvider {
  id: string
  [key: string]: unknown
}

/**
 * A scripted peer behind a SessionView-shaped transport. `deliver` models the
 * hub-side gate: false = delivery blocked (§7.2), the write never lands.
 */
export function createScriptedSession(peer: Peer, { deliver = () => true }: { deliver?: () => boolean } = {}) {
  const listeners = new Set<Handler>()
  const session = {
    send: (msg: unknown) => {
      if (!deliver()) {
        return false
      }
      const m = msg as { callId?: number }
      queueMicrotask(() => {
        peer(m as Record<string, unknown>, (reply) => {
          for (const l of [...listeners]) {
            l({ v: PROVIDERS_BRIDGE_API, callId: m.callId, ...reply })
          }
        }, (frame) => {
          for (const l of [...listeners]) {
            l(frame)
          }
        })
      })
      return true
    },
    onMessage: (handler: Handler) => listeners.add(handler),
    offMessage: (handler: Handler) => listeners.delete(handler),
  }
  return {
    session,
    listenerCount: () => listeners.size,
  }
}

export function descriptorOf(over: Record<string, unknown> = {}) {
  return {
    id: 'companion-chat',
    name: 'Companion Chat',
    tasks: ['chat-completion'],
    fields: {
      apiKey: { control: 'password', labelKey: 'x' },
      baseUrl: { control: 'text', labelKey: 'y' },
    },
    models: [
      { id: 'mistral-small' },
      { id: 'llama-3.3-70b' },
    ],
    ...over,
  }
}

export function contributing(providers: unknown[], extra: Record<string, unknown> = {}): Peer {
  return (msg, respond) => {
    if (msg.op === 'list') {
      respond({
        kind: 'result',
        data: { apiVersion: PROVIDERS_BRIDGE_API, providers, ...extra },
      })
    }
  }
}

/** Answer `list` with a verbatim payload — the shape the conformance kit hand-builds. */
export function listResponder(data: unknown): Peer {
  return (msg, respond) => {
    if (msg.op === 'list') {
      respond({ kind: 'result', data })
    }
  }
}

export async function installWith(peer: Peer, opts: { deliver?: () => boolean, requestTimeoutMs?: number, registry?: ReturnType<typeof createProviderPluginRegistry<RemoteProvider>> } = {}) {
  const { session } = createScriptedSession(peer, { deliver: opts.deliver })
  const registry = opts.registry ?? createProviderPluginRegistry<RemoteProvider>({
    session: {
      sessionId: () => undefined,
    },
  })
  const installed = await installBridgeProviders({
    session,
    address: 'ai.moeru.companion',
    host: registry.host,
    rpcOptions: { requestTimeoutMs: opts.requestTimeoutMs },
  })
  return { session, registry, ...installed }
}
