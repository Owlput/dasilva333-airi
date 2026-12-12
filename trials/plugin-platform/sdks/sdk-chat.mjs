// A mock in-process-first SDK registered under a stable key (§5.1). It owns
// its ENTIRE vocabulary: the entrypoint convention (`registerChat(api)`), its
// handshake, its channel APIs, and its disposal interface. The platform names
// none of this (§3: everything after hand-off is SDK-owned).

export function createChatSdk() {
  const drivers = new Map()
  const activity = []
  const handoffs = new Map() // name -> namespace[] (identity assertions, §7.2)
  // §6 law 4 — the chat SDK's HEAVY chain (mock "reply worker" + "voicepack
  // asset download") lives behind activation: it spawns only on first real
  // use, never at hand-off. Enablement enforcement at this boundary is what
  // saves bandwidth — and it is SDK-owned, invisible to the platform.
  const heavy = new Map() // name -> { workers, assetBytes }

  const hook = {
    key: 'chat',
    // §2 goal 1: guarded hooks with an init timeout — a hanging handshake
    // fails THIS hand-off, not the host.
    handoffTimeoutMs: 250,

    async onHandoffInProcess(namespace, info) {
      if (typeof namespace.registerChat !== 'function') {
        throw new TypeError('chat SDK vocabulary: entrypoint must export registerChat(api)')
      }
      handoffs.set(info.name, [...(handoffs.get(info.name) ?? []), namespace])
      const driver = await namespace.registerChat({
        plugin: info.name,
        note: line => activity.push({ name: info.name, line }),
      })
      drivers.set(info.name, driver ?? {})
    },

    onHandoffBridge(session, info) {
      session.onMessage(msg => activity.push({ name: info.name, line: `bridge ${JSON.stringify(msg)}` }))
      session.send({ t: 'chat:hello', from: 'chat-sdk' })
    },

    onDisable(info) {
      // §7.2: the SDK disconnects the plugin's contributions through its own
      // disposal interface. The platform guarantee is one-way: after disable,
      // no SDK call may reach the plugin — enforced HERE, cooperatively.
      if (info.reason === 'reload') {
        // §8.3 — plugin-defined refresh semantics are the SDK's call: chat
        // keeps the heavy chain WARM across a reload, then re-runs its
        // handshake on re-hand-off. Only a real disable tears down (§7.2).
        activity.push({ name: info.name, line: 'chat-sdk reload refresh' })
        return
      }
      drivers.delete(info.name)
      heavy.delete(info.name)
      activity.push({ name: info.name, line: 'chat-sdk disposed' })
    },
  }

  function send(name, text) {
    const driver = drivers.get(name)
    if (!driver) {
      throw new Error(`chat: no live hand-off for "${name}" (disabled or never handed off)`)
    }
    if (typeof driver.send !== 'function') {
      throw new TypeError(`chat: driver for "${name}" has no send()`)
    }
    if (!heavy.has(name)) {
      // First activation: worker spawns, assets download — once.
      heavy.set(name, { workers: 1, assetBytes: 4096 })
      activity.push({ name, line: 'chat-sdk heavy chain activated' })
    }
    return driver.send(text)
  }

  /** §6 observability: what the heavy chain has allocated per plugin. */
  function heavyStats(name) {
    return heavy.get(name) ?? { workers: 0, assetBytes: 0 }
  }

  /**
   * §4.4 — a listing over the core registry (`view` comes from the platform,
   * enablement/load/fault state is the core's truth); the chat SDK only adds
   * its own vocabulary on top and keeps NO parallel truth.
   */
  function listing(view) {
    return view
      .filter(entry => entry.manifest?.sdkKeys?.includes('chat'))
      .map(entry => ({
        coreState: entry.state,
        channelLive: drivers.has(entry.name),
        messagesExchanged: activity.filter(item => item.name === entry.name).length,
      }))
  }

  return { hook, send, activity, handoffs, drivers, heavy, heavyStats, listing }
}
