/**
 * Unit proof for the §6.3 destination vocabulary: RPC correlation, streaming,
 * refusal semantics (delivery gate, error frames, timeouts, wedged peers), the
 * functions-never-cross guard, and ownership through the real P1 registry.
 */

import { describe, expect, it, vi } from 'vitest'

import { createProviderPluginRegistry } from './provider-plugin'
import { installBridgeProviders, PROVIDERS_BRIDGE_API } from './provider-plugin-bridge'

type Handler = (msg: unknown) => void
type Peer = (msg: Record<string, unknown>, respond: (reply: Record<string, unknown>) => void, push: (frame: Record<string, unknown>) => void) => void

/**
 * A scripted peer behind a SessionView-shaped transport. `deliver` models the
 * hub-side gate: false = delivery blocked (§7.2), the write never lands.
 */
function createScriptedSession(peer: Peer, { deliver = () => true }: { deliver?: () => boolean } = {}) {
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
  return { session, listenerCount: () => listeners.size }
}

function descriptorOf(over: Record<string, unknown> = {}) {
  return {
    id: 'companion-chat',
    name: 'Companion Chat',
    tasks: ['chat-completion'],
    fields: { apiKey: { control: 'password', labelKey: 'x' }, baseUrl: { control: 'text', labelKey: 'y' } },
    models: [{ id: 'mistral-small' }, { id: 'llama-3.3-70b' }],
    ...over,
  }
}

function contributing(providers: unknown[], extra: Record<string, unknown> = {}): Peer {
  return (msg, respond) => {
    if (msg.op === 'list') {
      respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers, ...extra } })
    }
  }
}

interface RemoteProvider {
  id: string
  [key: string]: any
}

async function installWith(peer: Peer, opts: { deliver?: () => boolean, requestTimeoutMs?: number, registry?: ReturnType<typeof createProviderPluginRegistry<RemoteProvider>> } = {}) {
  const { session } = createScriptedSession(peer, { deliver: opts.deliver })
  const registry = opts.registry ?? createProviderPluginRegistry<RemoteProvider>({ session: { sessionId: () => undefined } })
  const installed = await installBridgeProviders({
    session,
    address: 'ai.moeru.companion',
    host: registry.host,
    rpcOptions: { requestTimeoutMs: opts.requestTimeoutMs },
  })
  return { session, registry, ...installed }
}

describe('bridge provider installation (§6.3 catalogue plane)', () => {
  it('turns descriptors into owned remote entries through the real registry', async () => {
    const { registry, providers } = await installWith(contributing([descriptorOf()]))
    expect(providers).toHaveLength(1)
    const listed = registry.providers()
    expect(listed.map(entry => entry.id)).toEqual(['companion-chat'])
    expect(registry.ownerOf('companion-chat')).toBe('ai.moeru.companion')
    const entry = providers[0]
    expect(entry.remote).toBe(true)
    expect(entry.tasks).toEqual(['chat-completion'])
    expect(entry.requiresCredentials).toBe(true)
    expect(entry.nameLocalize({ t: (k: string) => k })).toBe('Companion Chat')
    // Withdraw-by-address is the destination's normal unit (§6.1) — no bridge-specific path.
    expect(registry.removeByOwner('ai.moeru.companion')).toBe(1)
    expect(registry.providers()).toEqual([])
  })

  it('refuses a contribution carrying functions: the engine plane never crosses', async () => {
    const bad = descriptorOf({ models: [{ id: 'x', name: () => 'nope' }] })
    await expect(installWith(contributing([bad]))).rejects.toThrow(/functions never cross/)
  })

  it('refuses an apiVersion the destination does not speak', async () => {
    await expect(installWith(contributing([descriptorOf()], { apiVersion: 99 }) as Peer))
      .rejects
      .toThrow(/apiVersion/)
  })

  it('refuses a descriptor without RPC-served tasks or fields', async () => {
    await expect(installWith(contributing([descriptorOf({ tasks: [] })]))).rejects.toThrow(/no RPC-served tasks/)
    await expect(installWith(contributing([descriptorOf({ fields: undefined })]))).rejects.toThrow(/no form fields/)
  })
})

describe('bridge provider rpc (providers.v1.* round-trips)', () => {
  it('invoke carries the per-call config inside the envelope (D3)', async () => {
    const seen: Array<Record<string, unknown>> = []
    const peer: Peer = (msg, respond) => {
      if (msg.op === 'list') {
        respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers: [descriptorOf()] } })
      }
      if (msg.op === 'invoke') {
        seen.push(msg)
        respond({ kind: 'result', data: { content: `echo:${JSON.stringify(msg.input)}` } })
      }
    }
    const { providers } = await installWith(peer)
    const client = providers[0].createProvider({ apiKey: 'sk-user-typed', baseUrl: 'http://peer' })
    const answer = await client.invoke('chat-completion', { messages: [{ role: 'user', content: 'hi' }] })
    expect(answer).toEqual({ content: 'echo:{"messages":[{"role":"user","content":"hi"}]}' })
    expect(seen).toHaveLength(1)
    // D3: exactly this call carries the credential; nothing global was consulted.
    expect(seen[0].config).toEqual({ apiKey: 'sk-user-typed', baseUrl: 'http://peer' })
    expect(seen[0].provider).toBe('companion-chat')
    expect(seen[0].task).toBe('chat-completion')
  })

  it('streams chunks in order and resolves from the done frame', async () => {
    const peer: Peer = (msg, respond) => {
      if (msg.op === 'list') {
        respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers: [descriptorOf({ models: 'listable' })] } })
      }
      if (msg.op === 'invoke') {
        const callId = msg.callId as number
        respond({ kind: 'chunk', data: 'a' })
        respond({ kind: 'chunk', data: 'b' })
        respond({ kind: 'done', data: 'ab' })
        expect(callId).toBeTypeOf('number')
      }
      if (msg.op === 'listModels') {
        respond({ kind: 'result', data: [{ id: 'fresh-from-peer' }] })
      }
    }
    const chunks: unknown[] = []
    const { providers, registry } = await installWith(peer)
    const client = providers[0].createProvider({ apiKey: 'k' })
    const final = await client.invokeStream('chat-completion', { prompt: 'go' }, (chunk: unknown) => chunks.push(chunk))
    expect(chunks).toEqual(['a', 'b'])
    expect(final).toBe('ab')
    // 'listable' forms answer through the RPC at runtime.
    await expect(registry.providers()[0].extraMethods.listModels()).resolves.toEqual([{ id: 'fresh-from-peer' }])
  })

  it('error frames reject with the peer message', async () => {
    const peer: Peer = (msg, respond) => {
      if (msg.op === 'list') {
        respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers: [descriptorOf()] } })
      }
      if (msg.op === 'invoke') {
        respond({ kind: 'error', message: 'upstream rate limit' })
      }
    }
    const { providers } = await installWith(peer)
    const client = providers[0].createProvider({ apiKey: 'k' })
    await expect(client.invoke('chat-completion', {})).rejects.toThrow('upstream rate limit')
  })

  it('a blocked send rejects at once: disable mid-call is observed, not hung (§7.2)', async () => {
    let allow = true
    const peer: Peer = (msg, respond) => {
      if (msg.op === 'list') {
        respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers: [descriptorOf()] } })
      }
    }
    const { session } = createScriptedSession(peer, { deliver: () => allow })
    const registry = createProviderPluginRegistry<RemoteProvider>({ session: { sessionId: () => undefined } })
    const { providers } = await installBridgeProviders({ session, address: 'a.b', host: registry.host })
    allow = false // disable lands after install, while the record is live
    await expect(providers[0].createProvider({}).invoke('chat-completion', {})).rejects.toThrow(/delivery blocked/)
  })

  it('a silent peer times out and sends cancel; close() drains pending', async () => {
    vi.useFakeTimers()
    try {
      const sent: Array<Record<string, unknown>> = []
      const peer: Peer = (msg, respond) => {
        sent.push(msg)
        if (msg.op === 'list') {
          respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers: [descriptorOf()] } })
        }
        // `invoke` never answers — a wedged peer.
      }
      const { session } = createScriptedSession(peer)
      const registry = createProviderPluginRegistry<RemoteProvider>({ session: { sessionId: () => undefined } })
      const { providers, rpc } = await installBridgeProviders({ session, address: 'a.b', host: registry.host, rpcOptions: { requestTimeoutMs: 100 } })
      const hanging = providers[0].createProvider({}).invoke('chat-completion', {})
      const assertion = expect(hanging).rejects.toThrow(/timed out after 100ms/)
      await vi.advanceTimersByTimeAsync(100)
      await assertion
      expect(sent.some(msg => msg.op === 'cancel')).toBe(true)
      // After close, even fresh calls refuse, and no listener remains.
      rpc.close()
      await expect(providers[0].createProvider({}).invoke('chat-completion', {})).rejects.toThrow(/closed/)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('a failed install leaves no listener behind', async () => {
    const { session, listenerCount } = createScriptedSession(contributing([descriptorOf()], { apiVersion: 77 }))
    const registry = createProviderPluginRegistry<RemoteProvider>({ session: { sessionId: () => undefined } })
    await expect(installBridgeProviders({ session, address: 'a.b', host: registry.host })).rejects.toThrow(/apiVersion/)
    expect(listenerCount()).toBe(0)
  })

  it('unknown callIds and non-vocabulary frames are ignored, calls still correlate (§9.2: the SDK owns the rest)', async () => {
    let pushFrame: (frame: Record<string, unknown>) => void = () => {}
    const peer: Peer = (msg, respond, push) => {
      pushFrame = push
      if (msg.op === 'list') {
        respond({ kind: 'result', data: { apiVersion: PROVIDERS_BRIDGE_API, providers: [descriptorOf()] } })
      }
      if (msg.op === 'cancel') {
        respond({ kind: 'result', data: { echoCallId: msg.callId } })
      }
    }
    const { session } = createScriptedSession(peer)
    const registry = createProviderPluginRegistry<RemoteProvider>({ session: { sessionId: () => undefined } })
    const { rpc } = await installBridgeProviders({ session, address: 'a.b', host: registry.host })
    // Strangers on the channel: no callId, a ghost callId, an unrelated shape. None may throw or settle anything.
    pushFrame({ hello: 'world' })
    pushFrame({ v: PROVIDERS_BRIDGE_API, callId: 9_999, kind: 'result', data: 'ghost' })
    expect(rpc.inflight).toBe(0)
    // Correlation survives the noise; and a payload cannot forge the envelope:
    // `callId: 42` in the payload is overridden by the reserved envelope id.
    const echoed = await rpc.request<{ echoCallId: number }>('cancel', { callId: 42 })
    expect(echoed.echoCallId).not.toBe(42)
  })
})
