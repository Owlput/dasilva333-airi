import type { HandoffInfo, SdkHook, SessionView } from '@proj-airi/plugin-sdk/plugin-host'
import type { HubPeerConn, RouteContext, RouteMiddleware } from '@proj-airi/server-runtime'

import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { describe, expect, it } from 'vitest'

import { createHubBridge } from './bridge'

/**
 * §9 / §10.4 — hub bridge adapter. The plugin-sdk suite proves the platform's
 * half over in-memory connections; this file proves the APP's half: the
 * translation between the 6121 wire events and the platform frames, the
 * legacy-peer invisibility fork, the authenticated-session establishment
 * signal, and the routing middleware enforcing the platform's delivery verdict
 * on the relay path. Fake hub connections only — no sockets, no server.
 */

type MessageListener = Parameters<HubPeerConn['onMessage']>[0]
type HubEvent = Parameters<MessageListener>[0]

function hubEvent(type: string, data: Record<string, unknown>): HubEvent {
  return {
    type,
    data,
    metadata: {
      event: { id: 'wire-test' },
      source: {
        id: 'peer',
        kind: 'plugin',
        plugin: { id: 'test-peer' },
      },
    },
  } as HubEvent
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

interface FakeHubConn extends HubPeerConn {
  sent: Array<Record<string, unknown>>
  closeCalls: number
  emitMessage: (event: HubEvent) => void
  markAuthenticated: () => void
  emitClose: () => void
}

function createFakeHubConn(id: string, { authenticated = false } = {}): FakeHubConn {
  const messageListeners = new Set<MessageListener>()
  const authListeners = new Set<() => void>()
  const closeListeners = new Set<() => void>()
  const sent: Array<Record<string, unknown>> = []
  let authed = authenticated
  const fake: FakeHubConn = {
    id,
    name: '',
    sent,
    closeCalls: 0,
    get authenticated() {
      return authed
    },
    send: (event) => {
      if (typeof event === 'string') {
        sent.push(JSON.parse(event))
        return
      }
      const message: unknown = event
      sent.push(message as Record<string, unknown>)
    },
    close: () => {
      fake.closeCalls += 1
    },
    onMessage: (l) => {
      messageListeners.add(l)
      return () => messageListeners.delete(l)
    },
    onAuthenticated: (l) => {
      authListeners.add(l)
      return () => authListeners.delete(l)
    },
    onClose: (l) => {
      closeListeners.add(l)
      return () => closeListeners.delete(l)
    },
    emitMessage: (event) => {
      for (const l of [...messageListeners]) {
        l(event)
      }
    },
    markAuthenticated: () => {
      authed = true
      for (const l of [...authListeners]) {
        l()
      }
    },
    emitClose: () => {
      for (const l of [...closeListeners]) {
        l()
      }
    },
  }
  return fake
}

function createFakeChannel() {
  let observer: ((conn: HubPeerConn) => void) | undefined
  const middlewares: RouteMiddleware[] = []
  return {
    channel: {
      onPeerConnection: (cb: (conn: HubPeerConn) => void) => {
        observer = cb
        return () => {
          observer = undefined
        }
      },
      addRoutingMiddleware: (mw: RouteMiddleware) => {
        middlewares.push(mw)
        return () => {
          const at = middlewares.indexOf(mw)
          if (at !== -1) {
            middlewares.splice(at, 1)
          }
        }
      },
    },
    connect: (conn: HubPeerConn) => observer?.(conn),
    /** First non-void middleware decision for an event from connId, else undefined (relay passes). */
    routeFrom: (connId: string) => {
      const ctx: RouteContext = {
        event: hubEvent('output:text', { text: 'relay me' }),
        fromPeer: {
          peer: { id: connId, send: () => {} },
          authenticated: true,
          name: connId,
        },
        peers: new Map(),
      }
      for (const mw of middlewares) {
        const decision = mw(ctx)
        if (decision) {
          return decision
        }
      }
    },
    middlewareCount: () => middlewares.length,
  }
}

function announceManifest(overrides: Record<string, unknown> = {}) {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    id: 'ai.moeru.wire-bridge',
    name: 'wire-bridge',
    version: '1.0.0',
    sdkKeys: ['providers'],
    ...overrides,
  }
}

function createWireScenario() {
  const platform = createPlatform()
  const received: Array<{ address: string, msg: unknown }> = []
  const handedOff: Array<{ address: string, session: SessionView }> = []
  const subscribed = new Set<string>()
  const hook: SdkHook = {
    onHandoffBridge: (session: unknown, info: HandoffInfo) => {
      const view = session as SessionView
      if (!subscribed.has(info.address)) {
        subscribed.add(info.address)
        view.onMessage(msg => received.push({ address: info.address, msg }))
      }
      handedOff.push({ address: info.address, session: view })
    },
  }
  const fake = createFakeChannel()
  return {
    platform,
    fake,
    received,
    handedOff,
    bridge: createHubBridge(platform, fake.channel),
    ready: platform.registerSdkHook('providers', hook),
  }
}

async function connectedPeer(s: ReturnType<typeof createWireScenario>, id = 'p1', manifest = announceManifest()) {
  await s.ready
  const conn = createFakeHubConn(id)
  s.fake.connect(conn)
  conn.markAuthenticated()
  conn.emitMessage(hubEvent('module:announce', { name: manifest.name, possibleEvents: [], manifest }))
  await settle()
  return conn
}

describe('hub bridge adapter (§9 wire side)', () => {
  it('a manifest-less module:announce stays a transport-only peer (§10.4)', async () => {
    const s = createWireScenario()
    await s.ready
    const conn = createFakeHubConn('legacy-1')
    s.fake.connect(conn)
    conn.markAuthenticated()
    conn.emitMessage(hubEvent('module:announce', { name: 'old-companion', possibleEvents: [] }))
    await settle()

    expect(s.platform.view()).toHaveLength(0)
    expect(conn.sent).toHaveLength(0) // no platform replies to plain peers
    expect(s.platform.bridgeDeliveryAllowed('legacy-1')).toBeNull()
    expect(s.fake.routeFrom('legacy-1')).toBeUndefined() // relay untouched
  })

  it('pre-auth announcements are dropped; establishment + announce records the bridge (§9.1/§9.2)', async () => {
    const s = createWireScenario()
    await s.ready
    const conn = createFakeHubConn('p1') // unauthenticated
    s.fake.connect(conn)
    conn.emitMessage(hubEvent('module:announce', {
      name: 'wire-bridge',
      possibleEvents: [],
      manifest: announceManifest(),
    }))
    await settle()
    expect(s.platform.view()).toHaveLength(0)

    conn.markAuthenticated() // hub reports its own establishment
    conn.emitMessage(hubEvent('module:announce', {
      name: 'wire-bridge',
      possibleEvents: [],
      manifest: announceManifest(),
    }))
    await settle()

    const record = s.platform.view().find(entry => entry.address === 'ai.moeru.wire-bridge')
    expect(record?.category).toBe('bridge')
    expect(record?.state).toBe('connected') // not handed off: disabled by default (§9.2 step 3)
    const ok = conn.sent.find(frame => frame.type === 'plugin:announce:ok')
    expect(ok).toBeDefined()
    expect((ok?.data as { unfulfilled: string[] }).unfulfilled).toEqual([])
  })

  it('plugin:sdk frames round-trip through the wire shapes (§5.1 opaque routing)', async () => {
    const s = createWireScenario()
    const conn = await connectedPeer(s)
    await s.platform.enable('ai.moeru.wire-bridge')
    await settle()

    // Outbound: the SDK's session view send surfaces as a typed wire event.
    s.handedOff[0].session.send({ hello: 'peer' })
    const outbound = conn.sent.find(frame => frame.type === 'plugin:sdk')
    expect(outbound?.data).toEqual({
      key: 'providers',
      msg: { hello: 'peer' },
    })

    // Inbound: a wire event reaches the same hook channel, not the registry.
    conn.emitMessage(hubEvent('plugin:sdk', {
      key: 'providers',
      msg: { ping: 1 },
    }))
    await settle()
    expect(s.received).toEqual([
      {
        address: 'ai.moeru.wire-bridge',
        msg: { ping: 1 },
      },
    ])
  })

  it('disable cuts relay delivery and the gate drops the peer\'s events (§7.2)', async () => {
    const s = createWireScenario()
    const conn = await connectedPeer(s)
    await s.platform.enable('ai.moeru.wire-bridge')
    await settle()
    expect(s.fake.routeFrom('p1')).toBeUndefined() // enabled: relay passes

    await s.platform.disable('ai.moeru.wire-bridge')
    await settle()
    expect(s.platform.bridgeDeliveryAllowed('p1')).toBe(false)
    expect(s.fake.routeFrom('p1')).toEqual({ type: 'drop' })

    conn.emitMessage(hubEvent('plugin:sdk', {
      key: 'providers',
      msg: { sneaky: true },
    }))
    await settle()
    expect(s.received.filter(entry => (entry.msg as { sneaky?: boolean }).sneaky)).toHaveLength(0)
    // The socket itself is NOT closed by a disable (§7.2: cut delivery, keep the link).
    expect(conn.closeCalls).toBe(0)
  })

  it('an invalid announcement is listed under a synthetic address and rejected on the wire (§4.2)', async () => {
    const s = createWireScenario()
    const conn = await connectedPeer(s, 'p1', announceManifest({ apiVersion: 'v99' }))
    await settle()

    const fail = conn.sent.find(frame => frame.type === 'plugin:announce:fail')
    expect(fail?.data).toMatchObject({ status: 'invalid' })
    expect(conn.closeCalls).toBe(1)
    const listed = s.platform.view().find(entry => entry.address === 'bridge-listed:p1')
    expect(listed?.state).toBe('invalid')
    expect(s.platform.view().find(entry => entry.address === 'ai.moeru.wire-bridge')).toBeUndefined()
  })

  it('a late join with a live id is rejected without touching the incumbent (§4.5)', async () => {
    const s = createWireScenario()
    await connectedPeer(s, 'p1')
    await s.platform.enable('ai.moeru.wire-bridge')
    await settle()

    const squatter = createFakeHubConn('p2')
    s.fake.connect(squatter)
    squatter.markAuthenticated()
    squatter.emitMessage(hubEvent('module:announce', {
      name: 'wire-bridge-clone',
      possibleEvents: [],
      manifest: announceManifest(),
    }))
    await settle()

    const fail = squatter.sent.find(frame => frame.type === 'plugin:announce:fail')
    expect(fail?.data).toMatchObject({ status: 'late-join' })
    expect(squatter.closeCalls).toBe(1)
    // Incumbent unaffected; squatter is transport-only afterwards (null = not platform traffic).
    expect(s.platform.view().filter(entry => entry.address === 'ai.moeru.wire-bridge')).toHaveLength(1)
    expect(s.platform.bridgeDeliveryAllowed('p2')).toBeNull()
    squatter.emitMessage(hubEvent('plugin:sdk', {
      key: 'providers',
      msg: { hijack: true },
    }))
    await settle()
    expect(s.received.filter(entry => (entry.msg as { hijack?: boolean }).hijack)).toHaveLength(0)
  })

  it('disconnect keeps record and enablement; a fresh link reclaims them (§7.2/§4.5)', async () => {
    const s = createWireScenario()
    const first = await connectedPeer(s, 'p1')
    await s.platform.enable('ai.moeru.wire-bridge')
    await settle()

    first.emitClose()
    await settle()
    expect(s.platform.view().find(entry => entry.address === 'ai.moeru.wire-bridge')?.state).toBe('disconnected')

    const second = await connectedPeer(s, 'p1-reborn')
    const record = s.platform.view().find(entry => entry.address === 'ai.moeru.wire-bridge')
    expect(record?.state).toBe('handed-off') // enabled at reconnect (§6: the connection is its own ask)
    expect(second.sent.some(frame => frame.type === 'plugin:announce:ok')).toBe(true)
  })

  it('detach unwires the adapter: no new observations, no gate (§10.1 hygiene)', async () => {
    const s = createWireScenario()
    await connectedPeer(s, 'p1')
    expect(s.fake.middlewareCount()).toBe(1)

    s.bridge.detach()
    expect(s.fake.middlewareCount()).toBe(0)

    const late = createFakeHubConn('p9')
    s.fake.connect(late) // observer is gone — the adapter never sees this peer
    late.markAuthenticated()
    late.emitMessage(hubEvent('module:announce', {
      name: 'ignored',
      possibleEvents: [],
      manifest: announceManifest({ id: 'ai.moeru.ignored' }),
    }))
    await settle()
    expect(s.platform.view().find(entry => entry.address === 'ai.moeru.ignored')).toBeUndefined()
    expect(s.fake.routeFrom('p9')).toBeUndefined()
  })
})
