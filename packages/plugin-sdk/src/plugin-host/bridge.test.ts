import type { BridgeConn, BridgeFrame } from './bridge'
import type { DisableInfo, HandoffInfo, SdkHook } from './hooks'

import { describe, expect, it } from 'vitest'

import { createBackoffSchedule, nextBackoffDelay } from './backoff'
import { validateAnnounceGrammar } from './bridge'
import { createPlatform } from './platform'

/**
 * §9 / §10.1 — bridge conformance over an IN-MEMORY transport: the same hub
 * protocol must run on any injected connection (§2 goal 3, §5.5). Scenarios
 * are ported from trials/plugin-platform/conformance.test.mjs §9, rewritten to
 * the settled contract: address-keyed identity (§4.5), invalid listing without
 * a `conflict`/`incompatible` state, late-join rejection creating NO record
 * (§4.5), and delivery gated on enablement + the established session — never
 * hand-off completion (§9.2). The trial's child-process WebSocket/outage legs
 * are replaced by their in-process equivalents (§9.3 schedule discipline), so
 * the suite runs without spawning anything.
 */

function announceBase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    name: 'test-bridge',
    version: '0.2.0',
    sdkKeys: ['telemetry'],
    ...overrides,
  }
}

interface MemoryConn {
  conn: BridgeConn
  outbox: Array<Record<string, unknown>>
  /** Peer -> hub frame. */
  deliver: (frame: BridgeFrame) => void
  closedWith: { code?: number, reason?: string } | null
}

function createMemoryConn(id: string): MemoryConn {
  let messageCb: ((frame: Record<string, unknown>) => void) | null = null
  let closeCb: (() => void) | null = null
  const outbox: Array<Record<string, unknown>> = []
  let ref: MemoryConn
  const conn: BridgeConn = {
    id,
    send: frame => outbox.push(frame),
    onMessage: (cb) => {
      messageCb = cb
      return () => {
        messageCb = null
      }
    },
    onClose: (cb) => {
      closeCb = cb
      return () => {
        closeCb = null
      }
    },
    close: (code?: number, reason?: string) => {
      ref.closedWith = { code, reason }
      closeCb?.()
    },
  }
  ref = {
    conn,
    outbox,
    closedWith: null,
    deliver: frame => messageCb?.(frame),
  }
  return ref
}

function createBridgeScenario() {
  const platform = createPlatform()
  const handoffLog: Array<{ address: string, info: HandoffInfo }> = []
  const disableLog: Array<{ address: string, reason: string }> = []
  const received = new Map<string, unknown[]>()
  const subscribed = new Set<string>()
  const handedOffSessions = new Map<string, unknown[]>()
  let slowHandoffMs = 0
  let registered = false

  const hook: SdkHook = {
    onHandoffBridge: async (session: unknown, info: HandoffInfo) => {
      // Subscribe FIRST, once per address (a real SDK keeps its listener
      // across a same-session re-hand-off rather than stacking duplicates).
      // The platform's §9.2 promise is that frames during the SDK handshake
      // are routed here, not gated.
      if (!subscribed.has(info.address)) {
        subscribed.add(info.address)
        ;(session as { onMessage: (cb: (msg: unknown) => void) => void }).onMessage((msg) => {
          const items = received.get(info.address) ?? []
          items.push(msg)
          received.set(info.address, items)
        })
      }
      if (slowHandoffMs > 0) {
        await new Promise(resolve => setTimeout(resolve, slowHandoffMs))
      }
      handoffLog.push({ address: info.address, info })
      const list = handedOffSessions.get(info.address) ?? []
      list.push(session)
      handedOffSessions.set(info.address, list)
    },
    onDisable: (info: DisableInfo) => {
      disableLog.push({ address: info.address, reason: info.reason })
    },
  }

  return {
    platform,
    handoffLog,
    disableLog,
    handedOffSessions,
    received,
    setSlowHandoff: (ms: number) => {
      slowHandoffMs = ms
    },
    register: async () => {
      if (!registered) {
        registered = true
        await platform.registerSdkHook('telemetry', hook)
      }
    },
    entry: (address: string) => platform.view().find(record => record.address === address),
  }
}

async function settle() {
  // Flush the microtask chains behind the hub's awaited hand-off loop.
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

async function connectedPeer(s: ReturnType<typeof createBridgeScenario>, id: string, address: string, name = address) {
  await s.register()
  const link = createMemoryConn(id)
  s.platform.attachPeer(link.conn, { established: true })
  link.deliver({
    t: 'announce',
    manifest: announceBase({ id: address, name }),
  })
  await settle()
  return link
}

describe('§9.2 handshake — establishment and announce grammar', () => {
  it('announce before an established session never creates a record (§9.1)', async () => {
    const s = createBridgeScenario()
    const link = createMemoryConn('unauth')
    s.platform.attachPeer(link.conn) // established: false
    link.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'ghost-bridge' }),
    })
    expect(s.platform.view()).toHaveLength(0)
    expect(link.outbox).toHaveLength(0)
  })

  it('unknown apiVersion: announce rejected, listed invalid, no policy entry (§4.2, §9.2)', async () => {
    const s = createBridgeScenario()
    await s.register()
    const link = createMemoryConn('rogue')
    s.platform.attachPeer(link.conn, { established: true })
    link.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'rogue-bridge', name: 'rogue-bridge', apiVersion: 'v2' }),
    })

    const listed = s.platform.view()[0]!
    expect(listed.state).toBe('invalid')
    expect(listed.validation.status).toBe('invalid')
    expect(listed.validation.reasons.join(' ')).toContain('apiVersion must be "v1"')
    expect(link.outbox[0]).toMatchObject({ t: 'announce:fail', status: 'invalid' })
    expect(link.closedWith).not.toBeNull()
    // Listing-only (§4.2): a rejected announce lives nowhere else — no
    // enablement, not even the `known` stamp.
    const policy = s.platform.policy.snapshot()
    expect(policy.known).toHaveLength(0)
    expect(policy.enabled).toHaveLength(0)
  })

  it('a rejected announce claims no identity: its listed address cannot quarantine the incumbent (§4.5)', async () => {
    const s = createBridgeScenario()
    await connectedPeer(s, 'p1', 'taken-id')
    await s.platform.enable('taken-id')

    const rogue = createMemoryConn('p2')
    s.platform.attachPeer(rogue.conn, { established: true })
    // Grammar-broken AND squatting: rejected on grammar, recorded under a
    // synthetic address, so the registry still resolves "taken-id" to exactly
    // one, unaffected record.
    rogue.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'taken-id', apiVersion: 'v9', sdkKeys: [] }),
    })
    expect(s.platform.view().filter(record => record.address === 'taken-id')).toHaveLength(1)
    expect(s.entry('taken-id')!.state).toBe('handed-off')
    expect(s.entry('taken-id')!.recordKey).toBe('bridge:taken-id')
  })

  it('missing id: invalid (§4.5 — a bridge has no path fallback)', () => {
    const validation = validateAnnounceGrammar(announceBase({ name: 'no-id' }))
    expect(validation.status).toBe('invalid')
    expect(validation.reasons.join(' ')).toContain('id is required')
  })

  it('empty sdkKeys: invalid grammar rejected and listed (§4.2)', async () => {
    const s = createBridgeScenario()
    await s.register()
    const link = createMemoryConn('hollow')
    s.platform.attachPeer(link.conn, { established: true })
    link.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'hollow-bridge', name: 'hollow-bridge', sdkKeys: [] }),
    })
    const listed = s.platform.view()[0]!
    expect(listed.state).toBe('invalid')
    expect(listed.name).toBe('hollow-bridge')
  })

  it('a declared-but-unregistered SDK key is recorded unfulfilled and reported to the peer (§4.2, §5.2)', async () => {
    const s = createBridgeScenario()
    // Only 'telemetry' gets registered; 'unobtainium' stays unfulfilled —
    // partial coverage is the plugin's choice, not a rejection.
    const link = createMemoryConn('odd')
    await s.register()
    s.platform.attachPeer(link.conn, { established: true })
    link.deliver({
      t: 'announce',
      manifest: announceBase({
        id: 'odd-bridge',
        name: 'odd-bridge',
        sdkKeys: ['telemetry', 'unobtainium'],
      }),
    })
    await settle()

    expect(link.outbox.at(-1)).toMatchObject({
      t: 'announce:ok',
      unfulfilled: ['unobtainium'],
    })
    let record = s.entry('odd-bridge')!
    expect(record.sdkStatuses.unobtainium).toBe('unfulfilled-SDK')
    // Partial coverage is the plugin's choice (§4.2/§5.2): enabling still
    // hands off the registered key while the unregistered one stays recorded.
    await s.platform.enable('odd-bridge')
    record = s.entry('odd-bridge')!
    expect(record.state).toBe('handed-off')
    expect(record.sdkStatuses.telemetry).toBe('handed-off')
    expect(record.sdkStatuses.unobtainium).toBe('unfulfilled-SDK')
  })

  it('duplicate names are accepted — announcements are id-addressed (§4.5)', async () => {
    const s = createBridgeScenario()
    await connectedPeer(s, 'p1', 'x.moeru/first', 'shared-name')
    await connectedPeer(s, 'p2', 'x.moeru/second', 'shared-name')
    const twin = s.platform.view().filter(record => record.name === 'shared-name')
    expect(twin).toHaveLength(2)
    expect(twin.every(record => record.state === 'connected')).toBe(true)
    // Both are independently enable-able and hand off independently.
    await s.platform.enable('x.moeru/first')
    await s.platform.enable('x.moeru/second')
    const after = s.platform.view().filter(record => record.name === 'shared-name')
    expect(after.map(record => record.state)).toEqual(['handed-off', 'handed-off'])
  })
})

describe('§4.5 late join vs reconnect', () => {
  it('announcing a live record id is a late join: rejected, no record, incumbent unaffected', async () => {
    const s = createBridgeScenario()
    const incumbent = await connectedPeer(s, 'p1', 'taken-id')
    await s.platform.enable('taken-id')
    expect(incumbent.outbox.at(-1)).toMatchObject({ t: 'announce:ok' })

    const squatter = createMemoryConn('p2')
    s.platform.attachPeer(squatter.conn, { established: true })
    squatter.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'taken-id', name: 'squatter' }),
    })

    expect(squatter.outbox[0]).toMatchObject({ t: 'announce:fail', status: 'late-join' })
    expect(squatter.closedWith).not.toBeNull()
    // Nothing recorded but the incumbent — rejection is the peer's problem,
    // no invalid record, nothing GC'd (§4.5).
    expect(s.platform.view().filter(record => record.address === 'taken-id')).toHaveLength(1)
    expect(s.entry('taken-id')!.state).toBe('handed-off')
    // And the rejected conn delivers nothing even if it keeps talking.
    squatter.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark' },
    })
    expect(s.received.get('taken-id')).toBeUndefined()
  })

  it('re-announcing one\'s OWN disconnected record is a reconnect, not a collision (§7.2)', async () => {
    const s = createBridgeScenario()
    const first = await connectedPeer(s, 'p1', 'home-automation')
    await s.platform.enable('home-automation')

    // Peer drops the socket: normal lifecycle — no fault, enablement retained.
    first.conn.close()
    await settle()
    expect(s.entry('home-automation')!.state).toBe('disconnected')
    expect(s.entry('home-automation')!.faultKind).toBeNull()
    expect(s.platform.policy.snapshot().enabled).toContain('home-automation')
    expect(s.disableLog.some(entry => entry.reason === 'disconnected')).toBe(true)

    const second = createMemoryConn('p2')
    s.platform.attachPeer(second.conn, { established: true })
    second.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'home-automation' }),
    })
    await settle()
    // Reclaimed: still ONE record, live again, and — still enabled — handed off.
    expect(s.platform.view().filter(record => record.address === 'home-automation')).toHaveLength(1)
    expect(s.entry('home-automation')!.state).toBe('handed-off')
    const trail = s.platform.transitions('home-automation')
      .map(event => event.type === 'transition'
        ? `${event.from}->${event.to}`
        : '')
    expect(trail).toContain('disconnected->connected')
    expect(trail).toContain('connected->handed-off')
  })
})

describe('§7.1/§7.2/§9.2 enablement gates delivery', () => {
  it('new bridge defaults disabled: live session, no hand-off, nothing delivered', async () => {
    const s = createBridgeScenario()
    const link = await connectedPeer(s, 'p1', 'home-automation')
    expect(s.entry('home-automation')!.state).toBe('connected')
    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark', seq: 1 },
    })
    expect(s.received.get('home-automation')).toBeUndefined()
    expect(s.platform.bridgeStats('home-automation')!.blockedAfterDisable).toBe(1)
    expect(s.handoffLog).toHaveLength(0)
  })

  it('enable hands off the LIVE session; disable blocks both ways; re-enable re-hands the SAME session', async () => {
    const s = createBridgeScenario()
    const link = await connectedPeer(s, 'p1', 'home-automation')
    await s.platform.enable('home-automation')
    expect(s.entry('home-automation')!.state).toBe('handed-off')
    expect(s.handedOffSessions.get('home-automation')).toHaveLength(1)
    const firstSession = s.handedOffSessions.get('home-automation')![0] as { send: (msg: unknown) => boolean, manifest: Record<string, unknown> }

    // The session view carries the §4.5 machine identity, not the name.
    expect(firstSession.manifest.name).toBeTruthy()
    expect(firstSession.send({ hello: 1 })).toBe(true)
    expect(link.outbox.some(frame => frame.t === 'sdk')).toBe(true)

    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark', seq: 1 },
    })
    expect(s.received.get('home-automation')).toHaveLength(1)

    // §7.2 disable: cut externally and completely, BOTH ways — the socket
    // stays open, closing was never the mechanism.
    await s.platform.disable('home-automation')
    expect(s.entry('home-automation')!.state).toBe('disabled')
    expect(link.closedWith).toBeNull()
    expect(s.disableLog.some(entry => entry.reason === 'user-disabled')).toBe(true)
    const frozen = (s.received.get('home-automation') ?? []).length
    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark', seq: 2 },
    })
    expect((s.received.get('home-automation') ?? []).length).toBe(frozen)
    expect(firstSession.send({ hello: 2 })).toBe(false)
    expect(s.platform.bridgeStats('home-automation')!.blockedAfterDisable).toBeGreaterThan(0)

    // Re-enable re-hands the SAME live session (§7.2).
    await s.platform.enable('home-automation')
    const secondSession = s.handedOffSessions.get('home-automation')!.at(-1)
    expect(secondSession).toBe(firstSession)
    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark', seq: 3 },
    })
    expect((s.received.get('home-automation') ?? []).length).toBe(frozen + 1)
  })

  it('delivery is never gated behind hand-off completion (§9.2): frames flow during the SDK handshake', async () => {
    const s = createBridgeScenario()
    s.setSlowHandoff(50) // the telemetry SDK handshake is still in flight
    await s.register()
    const link = createMemoryConn('p1')
    s.platform.attachPeer(link.conn, { established: true })
    // Enabled BEFORE connect: hand-off starts at announce (§9.2 step 3).
    await s.platform.policy.setEnabled('late-handshake', true)
    link.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'late-handshake' }),
    })
    expect(link.outbox.find(frame => frame.t === 'announce:ok')).toBeTruthy()

    // Immediately — onHandoffBridge is still awaiting its 50ms handshake —
    // the peer sends. The hub routes it into the session channel it created
    // under the settled-first state flip; `handed-off` completion never gates.
    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark', seq: 1 },
    })
    expect(s.received.get('late-handshake')).toHaveLength(1)
    expect(s.platform.bridgeStats('late-handshake')!.blockedAfterDisable).toBe(0)

    await new Promise(resolve => setTimeout(resolve, 120))
    expect(s.handoffLog).toHaveLength(1) // and the handshake settled after
  })

  it('bridge enablement of an unknown address persists ahead of the announce (§7.1)', async () => {
    const s = createBridgeScenario()
    await s.register()
    // No record exists yet — the permission is stored by address, applied at
    // connect (enablement is permission, connection is the ask).
    await s.platform.enable('never-seen-yet')
    expect(s.platform.policy.snapshot().enabled).toContain('never-seen-yet')
    const link = createMemoryConn('p1')
    s.platform.attachPeer(link.conn, { established: true })
    link.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'never-seen-yet' }),
    })
    await settle()
    expect(s.entry('never-seen-yet')!.state).toBe('handed-off')
  })

  it('policy.known is stamped on a clean announce (§7.1)', async () => {
    const s = createBridgeScenario()
    await connectedPeer(s, 'p1', 'home-automation')
    expect(s.platform.policy.snapshot().known).toContain('home-automation')
  })

  it('a wiring-collided hook key blocks the bridge per-SDK without faulting the record (§5.2)', async () => {
    const s = createBridgeScenario()
    await s.register()
    // Second registration of the same key => wiring collision (§5.2).
    await s.platform.registerSdkHook('telemetry', {
      onHandoffBridge: () => {},
    })
    const link = createMemoryConn('p1')
    s.platform.attachPeer(link.conn, { established: true })
    await s.platform.policy.setEnabled('collided-bridge', true)
    link.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'collided-bridge' }),
    })
    await settle()
    const record = s.entry('collided-bridge')!
    expect(record.sdkStatuses.telemetry).toBe('blocked-wiring')
    // Delivery to the colliding key is cut...
    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark' },
    })
    expect(s.received.get('collided-bridge')).toBeUndefined()
    // ...while the disable notification still reaches the SDKs (§7.2).
    await s.platform.disable('collided-bridge')
    await settle()
    expect(s.disableLog.some(entry => entry.address === 'collided-bridge')).toBe(true)
  })
})

describe('§7.4/§8.3 developer surfaces', () => {
  it('override hands off a disabled connected bridge without touching enablement', async () => {
    const s = createBridgeScenario()
    const link = await connectedPeer(s, 'p1', 'lab-bridge')
    expect(s.entry('lab-bridge')!.state).toBe('connected')
    await s.platform.overrideLoad('lab-bridge')
    expect(s.entry('lab-bridge')!.state).toBe('handed-off')
    link.deliver({
      t: 'sdk',
      key: 'telemetry',
      msg: { topic: 'spark' },
    })
    expect(s.received.get('lab-bridge')).toHaveLength(1)
    expect(s.platform.policy.snapshot().enabled.includes('lab-bridge')).toBe(false)
  })

  it('a bridge reload IS the reconnect: reason reload, link dropped, re-announce re-hands (§8.3, §6)', async () => {
    const s = createBridgeScenario()
    const link = await connectedPeer(s, 'p1', 'home-automation')
    await s.platform.enable('home-automation')
    await s.platform.reload('home-automation')
    expect(s.disableLog.some(entry => entry.reason === 'reload')).toBe(true)
    expect(link.closedWith?.reason).toBe('reload: reconnect')
    expect(s.entry('home-automation')!.state).toBe('disconnected')
    // Enablement survived; the reconnect follows it automatically.
    expect(s.platform.policy.snapshot().enabled).toContain('home-automation')
    const second = createMemoryConn('p2')
    s.platform.attachPeer(second.conn, { established: true })
    second.deliver({
      t: 'announce',
      manifest: announceBase({ id: 'home-automation' }),
    })
    await settle()
    expect(s.entry('home-automation')!.state).toBe('handed-off')
  })

  it('reload of a bridge with no live link throws (live sessions only, §8.3)', async () => {
    const s = createBridgeScenario()
    const link = await connectedPeer(s, 'p1', 'home-automation')
    await s.platform.enable('home-automation')
    link.conn.close() // dropped: disconnected, no live link
    await settle()
    await expect(s.platform.reload('home-automation')).rejects.toThrow(/live session/i)
  })

  it('sessions expose bridges as out-of-process with per-SDK statuses (§8.3)', async () => {
    const s = createBridgeScenario()
    await connectedPeer(s, 'p1', 'home-automation')
    await s.platform.enable('home-automation')
    const bridge = s.platform.sessions().find(session => session.address === 'home-automation')
    expect(bridge).toMatchObject({ runtime: 'out-of-process', phase: 'handed-off' })
    expect(bridge!.sdkStatuses.telemetry).toBe('handed-off')
  })

  it('deliveryAllowed is the hub gate: null for transport-only peers, false when disabled (§7.2)', async () => {
    const s = createBridgeScenario()
    const link = await connectedPeer(s, 'p1', 'home-automation')
    // Announced but disabled => the real hub must drop its frames.
    expect(s.platform.bridgeDeliveryAllowed('p1')).toBe(false)
    await s.platform.enable('home-automation')
    expect(s.platform.bridgeDeliveryAllowed('p1')).toBe(true)
    await s.platform.disable('home-automation')
    expect(s.platform.bridgeDeliveryAllowed('p1')).toBe(false)
    // A plain (never-announcing) peer is not the platform's business: relay
    // flows for external companion clients stay untouched (§10.4).
    const plain = createMemoryConn('p2')
    s.platform.attachPeer(plain.conn, { established: true })
    expect(s.platform.bridgeDeliveryAllowed('p2')).toBeNull()
    void link
  })
})

describe('§9.3 client hygiene — backoff discipline', () => {
  it('reconnect delay grows exponentially and is capped', () => {
    expect(nextBackoffDelay(1, { baseMs: 40 })).toBe(40)
    expect(nextBackoffDelay(3, { baseMs: 40 })).toBe(160)
    expect(nextBackoffDelay(12, { baseMs: 40, maxMs: 500 })).toBe(500)
  })

  it('the schedule punishes consecutive failures, not history (reset on success)', () => {
    const schedule = createBackoffSchedule({ baseMs: 40, maxMs: 1000 })
    expect(schedule.next()).toBe(40)
    expect(schedule.next()).toBe(80)
    expect(schedule.next()).toBe(160)
    schedule.reset()
    expect(schedule.next()).toBe(40)
    expect(schedule.failures).toBe(1)
  })
})

describe('announce grammar validation (§9.2)', () => {
  it('accepts the manifest grammar shape minus entrypoints', () => {
    expect(validateAnnounceGrammar(announceBase({ id: 'ai.moeru.ok', name: 'ok-bridge' })).status).toBe('ok')
  })

  it('strips `entrypoints` from announcements without rejecting (bridges have no bytes, §4.1)', () => {
    // valibot object semantics drop unknown keys: the announcement is
    // grammar-valid; the stale field simply never reaches the record.
    const result = validateAnnounceGrammar(announceBase({
      id: 'ai.moeru.strip',
      name: 'strip-me',
      entrypoints: { default: './x.mjs' },
    }))
    expect(result.status).toBe('ok')
  })

  it('non-kebab name fails like a manifest would', () => {
    expect(validateAnnounceGrammar(announceBase({ id: 'x', name: 'Not Kebab' })).status).toBe('invalid')
  })
})
