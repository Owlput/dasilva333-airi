// A mock SDK that is equally at home with an in-process namespace or a bridge
// session — the SAME hook (§5.2). Its post-hand-off handshake — hello/cap
// exchange, then data-plane `spark:notify` / `context:update` payloads — is
// entirely SDK vocabulary the platform never sees (§9.2: "everything after
// hand-off is the SDK's own handshake and vocabulary").

export function createTelemetrySdk() {
  const sparks = [] // { name, topic, seq }
  const capabilities = new Map()
  const phase = new Map()
  const handoffs = new Map()
  // §8.3 — the refresh mode a plugin DECLARED through this SDK's own
  // vocabulary ('hot' survives a reload; anything else means tear-down and
  // redo). The platform never sees this field; it only re-ran hand-off.
  const refreshMode = new Map()

  const hook = {
    key: 'telemetry',
    handoffTimeoutMs: 250,

    async onHandoffInProcess(namespace, info) {
      if (typeof namespace.exportTelemetry !== 'function') {
        throw new TypeError('telemetry SDK vocabulary: entrypoint must export exportTelemetry(api)')
      }
      handoffs.set(info.name, [
        ...(handoffs.get(info.name) ?? []),
        namespace,
      ])
      const api = await namespace.exportTelemetry({
        emit: (topic, payload) => sparks.push({ name: info.name, topic, seq: payload?.seq ?? null }),
      })
      capabilities.set(info.name, api?.capabilities ?? ['spark'])
      refreshMode.set(info.name, api?.refresh ?? 'full')
      phase.set(info.name, 'ready')
    },

    onHandoffBridge(session, info) {
      handoffs.set(info.name, [
        ...(handoffs.get(info.name) ?? []),
        session,
      ])
      phase.set(info.name, 'hello')
      // The SDK's own negotiation over the established session.
      session.send({ t: 'hello', sdk: 'telemetry', protocol: 2 })
      session.onMessage((msg) => {
        if (msg?.t === 'cap') {
          capabilities.set(info.name, msg.capabilities ?? [])
          phase.set(info.name, 'ready')
        }
        else if (msg?.topic === 'spark' || msg?.topic === 'context') {
          sparks.push({ name: info.name, topic: msg.topic, seq: msg.seq ?? null })
        }
      })
    },

    onDisable(info) {
      if (info.reason === 'reload' && refreshMode.get(info.name) === 'hot') {
        // §8.3 plugin-defined refresh: this plugin declared hot reload, so
        // the telemetry SDK keeps its negotiated capabilities.
        phase.set(info.name, 'hot-refresh')
        return
      }
      phase.set(info.name, 'closed')
      // Contributions disconnected; a later re-enable re-hands the same
      // session (bridge) or namespace (in-process).
    },
  }

  function sparksFor(name) {
    return sparks.filter(spark => spark.name === name)
  }

  /** §4.4 — registry-derived enablement/load state + telemetry's own truth. */
  function listing(view) {
    return view
      .filter(entry => entry.manifest?.sdkKeys?.includes('telemetry'))
      .map(entry => ({
        coreState: entry.state,
        handshakePhase: phase.get(entry.name) ?? 'none',
        capabilities: capabilities.get(entry.name) ?? null,
        sparksReceived: sparksFor(entry.name).length,
      }))
  }

  return {
    hook,
    sparks,
    sparksFor,
    capabilities,
    phase,
    refreshMode,
    handoffs,
    listing,
  }
}
