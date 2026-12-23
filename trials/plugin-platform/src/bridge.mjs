// §9 — Out-of-process plugins and bridges. The hub enforces exactly the
// platform steps of §9.2: established session BEFORE hand-off (establishment
// delegated to the auth SDK — token policy is outside this contract), announce
// validation with the SAME §4.2 statuses and identity grammar, and enablement
// as an INDEPENDENT gate. Everything after hand-off — capability exchange,
// readiness, data-plane payloads — is opaque `sdk` frames the hub routes
// without interpretation (§3). `sdkKeys` replaces `possibleEvents`: there is
// no event-level declaration or drop-filter (§9.2).
//
// Platform-agnostic: connections arrive as an injected transport (§5.5) —
// in-memory, IPC, or WebSocket all carry the same protocol shape (§2 goal 3).

import { validateAnnounce } from './protocol'
import { noopLogger, RegistryStates, SdkStatuses } from './registry'

export function createBridgeHub({ registry, policy, hooks, authSdk, log = noopLogger } = {}) {
  // connId -> live link state
  const links = new Map()

  /**
   * Attach one inbound peer connection. `conn` = { id, send(object), onMessage(cb), onClose(cb), close() }.
   */
  function attach(conn) {
    const state = {
      conn,
      phase: 'awaiting-auth',
      session: null, // established (auth SDK) but not yet announced
      recordId: null,
      overrideHandoff: false, // §7.4 developer override applies to bridges too
      channels: new Map(), // sdkKey -> { handlers:Set }
      stats: { fromPeer: 0, toPeer: 0, blockedAfterDisable: 0 },
    }

    conn.onMessage((frame) => {
      try {
        handleFrame(state, frame)
      }
      catch (error) {
        log.warn('bridge frame failed', {
          error: String(error?.message ?? error),
        })
      }
    })

    conn.onClose(() => {
      // §7.2 — a bridge peer dropping its connection is NORMAL lifecycle, not
      // a fault: record it, notify the SDKs, keep the record and enablement,
      // no fault prompt. Reconnection re-hands the session if still enabled.
      const record = state.recordId
        ? registry.get(state.recordId)
        : null
      state.phase = 'closed'
      links.delete(state.conn.id)
      if (record) {
        if (record.state === RegistryStates.HandedOff || record.state === RegistryStates.Connected) {
          hooks.notifyDisable({ record, category: 'bridge', reason: 'disconnected' }).catch(() => {})
        }
        registry.setState(record.recordId, RegistryStates.Disconnected, 'peer dropped connection (normal lifecycle)')
      }
    })

    links.set(state.conn.id, state)
    return state
  }

  function handleFrame(state, frame) {
    // Step 1 (§9.2): establish the session through the AUTH SDK. The platform
    // only enforces established-session-before-hand-off; mechanics are
    // auth-SDK owned.
    if (frame?.t === 'auth') {
      if (state.phase !== 'awaiting-auth') {
        return drop(state, 'unexpected auth frame')
      }
      const established = authSdk
        ? authSdk.authenticate(frame, state.conn)
        : { principal: 'anonymous' }
      if (!established) {
        state.conn.send({ t: 'auth:fail', reason: 'auth SDK rejected the session' })
        state.conn.close(4001, 'auth failed')
        state.phase = 'closed'
        return
      }
      state.session = { establishedBy: 'auth-sdk', principal: established.principal ?? null }
      state.phase = 'awaiting-announce'
      state.conn.send({ t: 'auth:ok' })
      return
    }

    // Step 2 (§9.2): announce, same identity grammar as a manifest, validated
    // before hand-off with the same §4.2 statuses.
    if (frame?.t === 'announce') {
      if (state.phase !== 'awaiting-announce') {
        return drop(state, 'announce before established session')
      }
      const validation = validateAnnounce(frame.manifest ?? {})
      const name = frame.manifest?.name

      if (!validation.ok) {
        // Unknown apiVersion rejected; empty sdkKeys invalid; both LISTED,
        // never silently dropped (§4.2). Enablement never overrides version
        // rejection.
        if (validation.listed !== false) {
          registry.add({
            recordId: `bridge-listed:${name ?? 'unknown'}:${state.conn.id}`,
            name: name ?? `(unreadable:${state.conn.id})`,
            category: 'bridge',
            sourceId: 'hub',
            manifest: frame.manifest,
            validation: { status: validation.status, reasons: validation.reasons },
            // Parity with the host: an invalid manifest is LISTED, not
            // faulted — §5.6 has no invalid lifecycle state.
            state: validation.status === 'incompatible'
              ? RegistryStates.Incompatible
              : RegistryStates.Discovered,
            invalid: validation.status === 'invalid',
            conflictWith: [],
            updatedAt: Date.now(),
          })
        }
        state.conn.send({ t: 'announce:fail', status: validation.status, reasons: validation.reasons })
        state.conn.close(4002, `announce ${validation.status}`)
        state.phase = 'closed'
        return
      }

      // §4.5 — a taken name is rejected at announce and LISTED as conflict.
      // A record claims a name only while it can run or persist: conflicted,
      // incompatible, and terminal-removal records do not block identity, and
      // a peer RECONNECTING to its own record (§7.2) is not a squatter.
      const ownRecordId = `bridge:${name}`
      const others = registry.recordsFor(name).filter(entry =>
        entry.recordId !== ownRecordId
        && entry.state !== RegistryStates.Conflict
        && entry.state !== RegistryStates.Incompatible
        && (entry.state !== RegistryStates.Faulted || entry.faultKind !== 'terminal'))
      const incumbent = others[0]
      if (incumbent) {
        const rejected = registry.add({
          recordId: `bridge-conflict:${name}:${state.conn.id}`,
          name,
          category: 'bridge',
          sourceId: 'hub',
          manifest: frame.manifest,
          validation: { status: 'ok', reasons: [] },
          state: RegistryStates.Discovered,
          conflictWith: [incumbent.recordId],
          updatedAt: Date.now(),
        })
        registry.setState(rejected.recordId, RegistryStates.Conflict, 'bridge announced a taken name')
        state.conn.send({
          t: 'announce:fail',
          status: 'conflict',
          reasons: [`name "${name}" is already claimed`],
        })
        state.conn.close(4003, 'conflict')
        state.phase = 'closed'
        return
      }

      // Reuse the record across reconnects (same manifest name = same
      // identity, §7.2 re-enable/reconnect rows).
      const recordId = `bridge:${name}`
      let record = registry.get(recordId)
      if (!record) {
        record = registry.add({
          recordId,
          name,
          category: 'bridge',
          sourceId: 'hub',
          manifest: frame.manifest,
          byteHandle: null, // bridges have no module bytes (§5.4)
          validation: { status: 'ok', reasons: [] },
          state: RegistryStates.Discovered,
          conflictWith: [],
          updatedAt: Date.now(),
        })
      }
      else {
        record.manifest = frame.manifest
      }
      state.recordId = recordId
      registry.setState(recordId, RegistryStates.Connected, 'session established, announced')

      // §5.2 — declared keys with no registered hook are RECORDED as
      // unfulfilled; the rest still hand off (partial coverage is the
      // plugin's choice).
      const unfulfilled = []
      for (const key of record.manifest.sdkKeys) {
        const hook = hooks.get(key)
        if (hooks.isCollided(key)) {
          registry.setSdkStatus(recordId, key, SdkStatuses.BlockedWiring)
          continue
        }
        if (!hook) {
          registry.setSdkStatus(recordId, key, SdkStatuses.Unfulfilled, 'no registered hook for this SDK key')
          unfulfilled.push(key)
        }
      }

      state.conn.send({ t: 'announce:ok', unfulfilled })

      // Step 3 (§9.2): enablement is an independent gate from auth. A disabled peer
      // may hold a live session but is never handed off, and nothing is delivered
      // to any SDK (§7.2). An enabled bridge is handed off at connect (§6).
      if (policy.isAllowed(name, 'bridge') || state.overrideHandoff) {
        handoffRecord(state)
      }
      return
    }

    // Everything after hand-off is SDK vocabulary; the hub only gates delivery.
    if (frame?.t === 'sdk') {
      const record = state.recordId
        ? registry.get(state.recordId)
        : null
      state.stats.fromPeer += 1
      const enabled = record && (policy.isAllowed(record.name, 'bridge') || state.overrideHandoff)
      if (!record || record.state !== RegistryStates.HandedOff || !enabled) {
        // §7.2 — after disable, the hub delivers NOTHING from a disabled peer
        // to any SDK. Cut explicitly, externally, completely by the hub.
        state.stats.blockedAfterDisable += 1
        return
      }
      const channel = state.channels.get(frame.key)
      if (!channel) {
        // No hand-off happened for that key (unfulfilled/collision): still an
        // established-session delivery decision, not an event-level filter —
        // the key is part of the §5.1 hand-off seam, not a payload schema.
        state.stats.blockedAfterDisable += 1
        return
      }
      for (const handler of [...channel.handlers]) {
        try {
          handler(frame.msg)
        }
        catch (error) {
          log.warn('SDK message handler failed', {
            error: String(error?.message ?? error),
          })
        }
      }
    }
  }

  function drop(state, reason) {
    log.debug('bridge frame dropped', { reason, phase: state.phase })
  }

  async function handoffRecord(state) {
    const record = registry.get(state.recordId)
    if (!record || record.state === RegistryStates.HandedOff) {
      return
    }

    // Flip the state FIRST so SDK handshakes may exchange frames immediately;
    // per-SDK statuses below still report the real outcome (§5.2).
    registry.setState(record.recordId, RegistryStates.HandedOff, 'established session handed off')

    for (const key of record.manifest.sdkKeys) {
      if (hooks.isCollided(key)) {
        registry.setSdkStatus(record.recordId, key, SdkStatuses.BlockedWiring)
        continue
      }
      if (!hooks.get(key)) {
        registry.setSdkStatus(record.recordId, key, SdkStatuses.Unfulfilled)
        continue
      }
      // §7.2 re-enable row: re-hands the SAME LIVE session. Channel objects
      // survive a disable (the socket was never the mechanism), so an SDK that
      // kept handlers attached resumes on the identical session view.
      let channel = state.channels.get(key)
      let sessionView
      if (channel) {
        sessionView = channel.sessionView
      }
      else {
        channel = {
          handlers: new Set(),
        }
        sessionView = createSessionView(state, record, key, channel)
        channel.sessionView = sessionView
        state.channels.set(key, channel)
      }
      // §5.2 — the platform hands off only established sessions; the raw
      // session crosses the seam and the SDK runs its own handshake over it.
      // Awaited so callers observe settled per-SDK statuses when enable()
      // resolves (hand-off ORDER across SDKs remains unordered, §5.2).
      await hooks.handoff({
        key,
        record,
        payload: sessionView,
        category: 'bridge',
      })
    }
  }

  function createSessionView(state, record, sdkKey, channel) {
    // The §5.1 "established session" shape an SDK receives: a channel, not a
    // contribution. Ids, payloads, and phases inside are SDK vocabulary.
    return {
      pluginName: record.name,
      sdkKey,
      manifest: structuredClone(record.manifest),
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
  function outbound(state, sdkKey, msg) {
    const record = state.recordId
      ? registry.get(state.recordId)
      : null
    if (!record) {
      return false
    }
    const enabled = policy.isAllowed(record.name, 'bridge') || state.overrideHandoff
    if (record.state !== RegistryStates.HandedOff || !enabled) {
      state.stats.blockedAfterDisable += 1
      return false
    }
    state.stats.toPeer += 1
    state.conn.send({ t: 'sdk', key: sdkKey, msg })
    return true
  }

  /** §7.1/§9.2 — enabling a known, connected peer re-hands the LIVE session. */
  async function onPluginEnabled(name) {
    for (const state of links.values()) {
      const record = state.recordId
        ? registry.get(state.recordId)
        : null
      if (record?.name === name && (record.state === RegistryStates.Connected || record.state === RegistryStates.Disabled)) {
        await handoffRecord(state)
        return true
      }
    }
    return false
  }

  /**
   * §7.2 — disabling a live bridge: notify the declared SDKs and cut delivery
   * EXTERNALLY at the hub. The socket may stay open — closing is never the
   * disable mechanism; delivery is.
   */
  function onPluginDisabled(name) {
    for (const state of links.values()) {
      const record = state.recordId
        ? registry.get(state.recordId)
        : null
      if (record?.name === name && record.state === RegistryStates.HandedOff) {
        // Channels persist so re-enable re-hands the SAME session (§7.2);
        // delivery is gated by state/enablement checks, not by teardown.
        registry.setState(record.recordId, RegistryStates.Disabled, 'bridge disabled: delivery cut, socket may stay open')
        hooks.notifyDisable({ record, category: 'bridge', reason: 'user-disabled' }).catch(() => {})
        return true
      }
    }
    return false
  }

  /**
   * §7.4 — sanctioned developer override: a disabled connected bridge can be
   * handed off for debugging too. Never bypasses the conflict rule.
   */
  function overrideHandoff(name) {
    for (const state of links.values()) {
      const record = state.recordId
        ? registry.get(state.recordId)
        : null
      if (record?.name === name && record.state === RegistryStates.Connected) {
        state.overrideHandoff = true
        handoffRecord(state)
        return true
      }
    }
    return false
  }

  function stats(name) {
    for (const state of links.values()) {
      const record = state.recordId
        ? registry.get(state.recordId)
        : null
      if (record?.name === name) {
        return { ...state.stats }
      }
    }
    return null
  }

  return {
    attach,
    onPluginEnabled,
    onPluginDisabled,
    overrideHandoff,
    stats,
  }
}
