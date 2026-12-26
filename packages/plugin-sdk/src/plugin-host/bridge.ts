import type { AnnounceV1 } from '@proj-airi/plugin-protocol/types'

import type { GrammarValidation } from './core'
import type { FaultKindType, Logger, RegistryRecord, RegistryStateType, SdkStatusType } from './registry'

import { announceV1Schema, PLUGIN_API_VERSION } from '@proj-airi/plugin-protocol/types'
import { safeParse } from 'valibot'

import { sdkKeysOf } from './core'
import { noopLogger, RegistryState as State, SdkStatus as Status } from './registry'

/**
 * §9 — Out-of-process plugins and bridges. The hub enforces exactly the
 * platform steps of §9.2: established session BEFORE hand-off (establishment
 * is delegated to the auth SDK / channel transport — token policy is outside
 * this contract, §9.1), announce validation with the SAME §4.2 statuses and
 * identity grammar, and enablement as an INDEPENDENT gate. Everything after
 * hand-off — capability exchange, readiness, data-plane payloads — is opaque
 * `sdk` frames the hub routes without interpretation (§3). `sdkKeys` replaces
 * `possibleEvents`: there is no event-level declaration or drop-filter (§9.2).
 *
 * Platform-agnostic: connections arrive as an injected transport (§5.5) —
 * in-memory, IPC, or WebSocket all carry the same protocol shape (§2 goal 3).
 *
 * Identity is the announced `id` (§4.5): a bridge has no source path to fall
 * back to, so `id` is required at announce. Announcements are NEVER keyed by
 * name — a duplicate name is accepted (warning is the application's concern,
 * §4.5), and an `id` colliding with a live record address is a late join,
 * rejected without creating a record.
 */

export type BridgeFrame
  = | { t: 'announce', manifest: unknown }
    | { t: 'sdk', key: string, msg: unknown }
    | { t: 'ping' }

export interface BridgeConn {
  /** Stable per-connection id (the transport's peer id). */
  id: string
  send: (frame: Record<string, unknown>) => void
  onMessage: (cb: (frame: Record<string, unknown>) => void) => () => void
  onClose: (cb: () => void) => () => void
  close: (code?: number, reason?: string) => void
}

export interface SessionView {
  /** §4.5 machine identity — SDKs key contributions on the id (§8.2). */
  address: string
  id: string
  name: string
  sdkKey: string
  manifest: AnnounceV1
  send: (msg: unknown) => boolean
  onMessage: (handler: (msg: unknown) => void) => void
  offMessage: (handler: (msg: unknown) => void) => void
  close: () => void
}

interface LinkState {
  conn: BridgeConn
  established: boolean
  recordKey: string | null
  overrideHandoff: boolean
  channels: Map<string, { handlers: Set<(msg: unknown) => void>, sessionView: SessionView }>
  stats: { fromPeer: number, toPeer: number, blockedAfterDisable: number }
  closed: boolean
}

export interface CreateBridgeHubOptions {
  registry: {
    get: (recordKey: string) => RegistryRecord | undefined
    add: (record: RegistryRecord) => RegistryRecord
    remove: (recordKey: string) => void
    recordsAtAddress: (address: string) => RegistryRecord[]
    setState: (recordKey: string, state: RegistryStateType, reason?: string | { faultKind?: FaultKindType, detail?: string }) => RegistryRecord | undefined
    setSdkStatus: (recordKey: string, sdkKey: string, status: SdkStatusType, detail?: unknown) => void
  }
  policy: {
    isAllowed: (address: string, category: 'bundled' | 'user' | 'bridge') => boolean
    noteKnown: (address: string) => Promise<void>
  }
  hooks: {
    get: (key: string) => unknown | null
    isCollided: (key: string) => boolean
    handoff: (args: { key: string, record: RegistryRecord, payload: unknown, category: 'bridge', reason?: string | null }) => Promise<unknown>
    notifyDisable: (args: { record: RegistryRecord, category: 'bridge', reason: string }) => Promise<void>
  }
  log?: Logger
}

/**
 * §9.2 step 2: the announce grammar is the manifest grammar minus
 * `entrypoints` with `id` required — the rejection reasons mirror §4.2 so the
 * UI distinguishes a version failure from any other grammar failure off the
 * record's own content (§11).
 */
export function validateAnnounceGrammar(data: unknown): GrammarValidation {
  const result = safeParse(announceV1Schema, data)
  if (result.success) {
    return { status: 'ok', reasons: [] }
  }
  const reasons = result.issues.map(issue => issue.message)
  if (typeof data === 'object' && data !== null && 'apiVersion' in data && (data as { apiVersion?: unknown }).apiVersion !== PLUGIN_API_VERSION) {
    reasons.unshift(`apiVersion must be "${PLUGIN_API_VERSION}"`)
  }
  return { status: 'invalid', reasons }
}

export function createBridgeHub({ registry, policy, hooks, log = noopLogger }: CreateBridgeHubOptions) {
  // connId -> live link state
  const links = new Map<string, LinkState>()

  /**
   * Attach one inbound peer connection. `established` marks the transport's
   * §9.1 auth outcome (the channel server owns token mechanics — the platform
   * only enforces established-session-before-hand-off, never HOW).
   */
  function attach(conn: BridgeConn, { established = false }: { established?: boolean } = {}): { establish: () => void } {
    const state: LinkState = {
      conn,
      established,
      recordKey: null,
      overrideHandoff: false,
      channels: new Map(),
      stats: { fromPeer: 0, toPeer: 0, blockedAfterDisable: 0 },
      closed: false,
    }

    conn.onMessage((frame) => {
      try {
        handleFrame(state, frame)
      }
      catch (error) {
        log.warn('bridge frame failed', {
          error: String((error as Error)?.message ?? error),
        })
      }
    })

    conn.onClose(() => {
      // §7.2 — a bridge peer dropping its connection is NORMAL lifecycle, not
      // a fault: notify the SDKs, keep the record and its enablement, no
      // fault prompt. Reconnection re-hands the session if still enabled.
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      state.closed = true
      links.delete(conn.id)
      if (record) {
        if (record.state === State.HandedOff || record.state === State.Connected) {
          void hooks.notifyDisable({ record, category: 'bridge', reason: 'disconnected' }).catch(() => {})
        }
        registry.setState(record.recordKey, State.Disconnected, 'peer dropped connection (normal lifecycle)')
      }
    })

    links.set(conn.id, state)
    return {
      establish() {
        state.established = true
      },
    }
  }

  function handleFrame(state: LinkState, frame: Record<string, unknown>) {
    if (frame?.t === 'announce') {
      if (!state.established) {
        // §9.1 — no hand-off without an established session; nothing to answer
        // before auth, the transport is expected to refuse these too.
        log.debug('bridge announce before established session (dropped)', { conn: state.conn.id })
        return
      }
      announce(state, frame.manifest)
      return
    }

    // Everything after hand-off is SDK vocabulary; the hub only gates delivery.
    if (frame?.t === 'sdk') {
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      state.stats.fromPeer += 1
      if (!record || !deliverable(state, record)) {
        // §7.2 — after disable, the hub delivers NOTHING from a disabled peer
        // to any SDK. Cut explicitly, externally, completely by the hub.
        // The gate reads enablement and the established session, NEVER
        // hand-off completion (§9.2): a peer sending during its own handshake
        // is delivered once its channel exists.
        state.stats.blockedAfterDisable += 1
        return
      }
      const channel = state.channels.get(String(frame.key))
      if (!channel) {
        // No hand-off happened for that key (unfulfilled/blocked-wiring):
        // still an established-session delivery decision, not an event-level
        // filter — the key is part of the §5.1 hand-off seam.
        state.stats.blockedAfterDisable += 1
        return
      }
      for (const handler of [...channel.handlers]) {
        try {
          handler(frame.msg)
        }
        catch (error) {
          log.warn('SDK message handler failed', {
            error: String((error as Error)?.message ?? error),
          })
        }
      }
    }
  }

  function announce(state: LinkState, data: unknown) {
    const candidate = data as { id?: unknown, name?: unknown } | null
    const name = typeof candidate?.name === 'string' && candidate.name.length > 0
      ? candidate.name
      : `(unreadable:${state.conn.id})`
    const validation = validateAnnounceGrammar(data)

    if (validation.status === 'invalid') {
      // §9.2 / §4.2: unknown apiVersion, missing id or empty sdkKeys → announce
      // REJECTED, and the failure is LISTED (`invalid`, never silently dropped).
      // The listing claims no identity: its synthetic address can never
      // quarantine or collide with a live record (§4.5; rejection is the peer's
      // problem, nothing is GC'd).
      const recordKey = `bridge-listed:${state.conn.id}`
      const manifest = (typeof data === 'object' && data !== null
        ? data
        : {}) as Record<string, unknown>
      const listed = registry.add({
        recordKey,
        address: recordKey,
        name,
        category: 'bridge',
        sourceId: 'hub',
        path: null,
        manifest,
        module: null,
        entryUrl: null,
        validation,
        state: State.Invalid,
        faultKind: null,
        sdkStatuses: {},
        updatedAt: Date.now(),
      })
      if (listed.state !== State.Invalid) {
        registry.setState(recordKey, State.Invalid, validation.reasons.join('; '))
      }
      state.conn.send({ t: 'announce:fail', status: 'invalid', reasons: validation.reasons })
      state.conn.close(4002, `announce ${validation.status}`)
      state.closed = true
      links.delete(state.conn.id)
      return
    }

    const manifest = data as AnnounceV1
    const address = manifest.id
    const incumbents = registry.recordsAtAddress(address)
    const reclaimable = incumbents.length <= 1
      && incumbents[0]?.category === 'bridge'
      && (incumbents[0]?.state === State.Disconnected || incumbents[0]?.state === State.Invalid || (incumbents[0]?.state === State.Faulted && incumbents[0]?.faultKind === 'terminal'))

    if (incumbents.length > 0 && !reclaimable) {
      // §4.5 — late join: the announced `id` belongs to a live record. The
      // hub refuses the announce; no record is created, no delivery is
      // established, and the incumbent is unaffected. Two peers announcing
      // the same id: the second lands here too.
      state.conn.send({
        t: 'announce:fail',
        status: 'late-join',
        reasons: [`id "${address}" is already claimed by a live record (§4.5)`],
      })
      state.conn.close(4003, 'late join')
      state.closed = true
      links.delete(state.conn.id)
      return
    }

    const recordKey = `bridge:${address}`
    let record = registry.get(recordKey)
    if (!record) {
      record = registry.add({
        recordKey,
        address,
        name: manifest.name,
        category: 'bridge',
        sourceId: 'hub',
        path: null,
        manifest,
        module: null,
        entryUrl: null, // bridges have no module bytes (§5.4)
        validation: { status: 'ok', reasons: [] },
        state: State.Discovered,
        faultKind: null,
        sdkStatuses: {},
        updatedAt: Date.now(),
      })
    }
    else {
      // Reconnect (§4.5/§7.2): re-announcing one's OWN disconnected record is
      // a reclaim, not a collision. Identity and enablement persist; stale
      // per-SDK statuses from the previous life are cleared.
      record.manifest = manifest
      record.name = manifest.name
      record.validation = { status: 'ok', reasons: [] }
      record.sdkStatuses = {}
      record.faultKind = null
    }
    state.recordKey = recordKey
    // §7.1 — a bridge that announced cleanly has been "seen": stamp known so
    // its next absence is a retained decision, not a new-peer default. A
    // rejected announce never reaches this line (§4.5: nothing else).
    void policy.noteKnown(address)
    registry.setState(recordKey, State.Connected, 'session established, announced')

    // §5.2 — declared keys with no registered hook are RECORDED as
    // unfulfilled; the rest still hand off (partial coverage is the plugin's
    // choice). The platform tells the peer what went unfulfilled.
    const unfulfilled: string[] = []
    for (const key of sdkKeysOf(record)) {
      if (hooks.isCollided(key)) {
        registry.setSdkStatus(recordKey, key, Status.BlockedWiring)
        continue
      }
      if (!hooks.get(key)) {
        registry.setSdkStatus(recordKey, key, Status.Unfulfilled, 'no registered hook for this SDK key')
        unfulfilled.push(key)
      }
    }

    state.conn.send({ t: 'announce:ok', unfulfilled })

    // §9.2 step 3: hand-off is gated by enablement — an INDEPENDENT gate from
    // auth. A disabled peer may hold a live session but is never handed off.
    // An enabled bridge is handed off AT CONNECT: the connection is its own
    // ask (§6).
    if (policy.isAllowed(address, 'bridge') || state.overrideHandoff) {
      void handoffRecord(state)
    }
  }

  /** §7.2/§9.2 — the delivery gate: enablement + the live session, never hand-off completion. */
  function deliverable(state: LinkState, record: RegistryRecord): boolean {
    if (state.closed || !state.established) {
      return false
    }
    if (record.state !== State.Connected && record.state !== State.HandedOff) {
      // disabled / faulted / disconnected / invalid: cut.
      return false
    }
    return policy.isAllowed(record.address, 'bridge') || state.overrideHandoff
  }

  async function handoffRecord(state: LinkState) {
    const record = state.recordKey
      ? registry.get(state.recordKey)
      : null
    if (!record || record.state === State.HandedOff) {
      return
    }

    // Flip the state FIRST, and create every channel SYNCHRONOUSLY below it,
    // so frames arriving while the hook loop is still settling are delivered
    // (§9.2: `handed-off` records that the loop settled — it is never a
    // delivery gate). Per-SDK statuses still report the real outcome (§5.2).
    registry.setState(record.recordKey, State.HandedOff, 'established session handed off')

    for (const key of sdkKeysOf(record)) {
      if (hooks.isCollided(key)) {
        registry.setSdkStatus(record.recordKey, key, Status.BlockedWiring)
        continue
      }
      if (!hooks.get(key)) {
        registry.setSdkStatus(record.recordKey, key, Status.Unfulfilled)
        continue
      }
      // §7.2 re-enable row: channels survive a disable (the socket was never
      // the mechanism), so re-hand-off reuses the SAME session view — an SDK
      // that kept handlers attached resumes on the identical session.
      let channel = state.channels.get(key)
      if (!channel) {
        const handlers = new Set<(msg: unknown) => void>()
        channel = {
          handlers,
          sessionView: createSessionView(state, record, key, { handlers }),
        }
        state.channels.set(key, channel)
      }
      // Awaited so callers observe settled per-SDK statuses when enable()
      // resolves (hand-off ORDER across SDKs remains unordered, §5.2).
      await hooks.handoff({
        key,
        record,
        payload: channel.sessionView,
        category: 'bridge',
      })
    }
  }

  function createSessionView(state: LinkState, record: RegistryRecord, sdkKey: string, channel: { handlers: Set<(msg: unknown) => void> }): SessionView {
    // The §5.1 "established session" shape an SDK receives: a channel, not a
    // contribution. Ids, payloads, and phases inside are SDK vocabulary.
    return {
      address: record.address,
      id: record.address,
      name: record.name,
      sdkKey,
      manifest: structuredClone(record.manifest as AnnounceV1),
      send: msg => outbound(state, sdkKey, msg),
      onMessage: handler => channel.handlers.add(handler),
      offMessage: handler => channel.handlers.delete(handler),
      close: () => state.conn.close(4000, 'SDK closed session'),
    }
  }

  /**
   * SDK→peer delivery. §7.2 asymmetry: the hub is the external choke point —
   * a disabled bridge is cut BOTH ways, not cooperatively.
   */
  function outbound(state: LinkState, sdkKey: string, msg: unknown): boolean {
    const record = state.recordKey
      ? registry.get(state.recordKey)
      : null
    if (!record || !deliverable(state, record)) {
      state.stats.blockedAfterDisable += 1
      return false
    }
    state.stats.toPeer += 1
    state.conn.send({ t: 'sdk', key: sdkKey, msg })
    return true
  }

  /** §7.1/§9.2 — enabling a known, connected peer re-hands the LIVE session. */
  async function onEnabled(address: string): Promise<boolean> {
    for (const state of [
      ...links.values(),
    ]) {
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      if (record?.address === address && (record.state === State.Connected || record.state === State.Disabled || record.state === State.Disconnected)) {
        await handoffRecord(state)
        return true
      }
    }
    return false
  }

  /**
   * §7.2 — disabling a live bridge: notify the declared SDKs and cut delivery
   * EXTERNALLY at the hub. The socket may stay open — closing is never the
   * disable mechanism; delivery is. Channels persist so re-enable re-hands the
   * SAME session.
   */
  function onDisabled(address: string): boolean {
    let touched = false
    for (const state of links.values()) {
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      if (record?.address === address && (record.state === State.HandedOff || record.state === State.Connected)) {
        if (record.state === State.HandedOff) {
          void hooks.notifyDisable({ record, category: 'bridge', reason: 'user-disabled' }).catch(() => {})
        }
        registry.setState(record.recordKey, State.Disabled, 'bridge disabled: delivery cut, socket may stay open')
        touched = true
      }
    }
    return touched
  }

  /**
   * §7.4 — sanctioned developer override: a disabled connected bridge can be
   * handed off for debugging too. The override bypasses enablement ONLY and
   * never writes it; invalid records have no live link to override.
   */
  async function overrideHandoff(address: string): Promise<boolean> {
    for (const state of links.values()) {
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      if (record?.address === address && record.state === State.Connected) {
        state.overrideHandoff = true
        await handoffRecord(state)
        return true
      }
    }
    return false
  }

  /**
   * §8.3 — a bridge's reload is the reconnect: disable notification with the
   * pinned `reload` reason (SDKs may keep warm state across it), then drop the
   * link; §9.3 client hygiene brings it back and re-hand-off follows the
   * retained enablement. The connection is its own ask (§6).
   */
  async function reload(address: string): Promise<boolean> {
    for (const state of links.values()) {
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      if (record?.address === address && (record.state === State.HandedOff || record.state === State.Connected)) {
        await hooks.notifyDisable({ record, category: 'bridge', reason: 'reload' })
        state.conn.close(4004, 'reload: reconnect')
        return true
      }
    }
    throw new Error(`Reload applies to a live session; no live link announces "${address}" (§8.3)`)
  }

  /**
   * Middleware seam (§7.2): the real hub asks per inbound frame whether this
   * connection's platform delivery is open. `null` = not a bridge-platform
   * peer (relay proceeds untouched); `false` = a bridge whose delivery is cut.
   */
  function deliveryAllowed(connId: string): boolean | null {
    const state = links.get(connId)
    if (!state) {
      return null
    }
    const record = state.recordKey
      ? registry.get(state.recordKey)
      : null
    if (!record) {
      // Attached but not (yet) announced: auth-only transport peer. The
      // hand-off gate cannot apply to something the platform has no record
      // of (§9.2 — announcements create the platform identity).
      return null
    }
    return deliverable(state, record)
  }

  function stats(address: string) {
    for (const state of links.values()) {
      const record = state.recordKey
        ? registry.get(state.recordKey)
        : null
      if (record?.address === address) {
        return { ...state.stats }
      }
    }
    return null
  }

  return {
    attach,
    onEnabled,
    onDisabled,
    overrideHandoff,
    reload,
    deliveryAllowed,
    stats,
    validateAnnounceGrammar,
  }
}

export type BridgeHub = ReturnType<typeof createBridgeHub>
