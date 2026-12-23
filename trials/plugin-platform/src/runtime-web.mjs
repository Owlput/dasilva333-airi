// §5.5 — the WEB runtime side of "one core, two runtimes". Deliberately
// contains ZERO `node:` imports (the same mechanical rule the core holds): a
// web host supplies fetched-script byte handles and in-memory persistence, and
// the SAME core boots untouched. §2 goal 3 — transport agnosticism: the bridge
// here runs over an in-memory link pair, and §10.3's "zero bytes at boot"
// harness becomes a call-counter assertion instead of a browser.
//
// This is the mocked stand-in for what §11 assigns to the hosting side (the
// web discovery/serving endpoint): manifests and module payloads arrive as
// data; the platform never cares where from.

/** Bundler-style static map: the web analogue of a filesystem scan. */
export function createWebManifestSource({ id = 'web', category = 'bundled', plugins = [] }) {
  const loadCounts = new Map()

  return {
    id,
    category,

    async discover() {
      return plugins.map((plugin) => {
        const name = plugin.manifest?.name ?? id
        return {
          path: null, // no manifest location on web (§11: serving is the host's side)
          recordId: `${id}:${name}`,
          manifest: plugin.manifest,
          byteHandle: async () => {
            // The "fetched script" of §5.1 — countable, so a harness can
            // assert the §5.4 boot guarantee without a browser.
            loadCounts.set(name, (loadCounts.get(name) ?? 0) + 1)
            return await Promise.resolve(plugin.namespace)
          },
        }
      })
    },

    // No probe(): removal faults are a filesystem-source concern (§7.2).

    loadsFor(name) {
      return loadCounts.get(name) ?? 0
    },
  }
}

/** In-memory policy store: the web analogue of "persisted alongside configs". */
export function createMemoryPolicyStore(initial = null) {
  let saved = initial
    ? structuredClone(initial)
    : null
  return {
    async load() {
      return saved
        ? structuredClone(saved)
        : null
    },
    async save(data) {
      saved = structuredClone(data)
    },
    get raw() {
      return saved
    },
  }
}

/**
 * A transport-agnostic link pair (§2 goal 3). Messages cross through
 * structuredClone so neither side ever sees the other's object references —
 * out-of-process semantics without a process, over the SAME hub code the
 * WebSocket adapter feeds.
 */
export function createInMemoryPair() {
  let a = null
  let b = null

  const makeEnd = id => ({
    id,
    _message: null,
    _close: null,
    send(message) {
      const peer = a?.id === id
        ? b
        : a
      if (!peer || this.closed) {
        return
      }
      // Async delivery like any real socket; cloned like a wire.
      queueMicrotask(() => peer._message?.(structuredClone(message)))
    },
    onMessage(handler) {
      this._message = handler
    },
    onClose(handler) {
      this._close = handler
    },
    close() {
      if (this.closed) {
        return
      }
      this.closed = true
      this._close?.()
      const peer = a?.id === id
        ? b
        : a
      peer?.close()
    },
    closed: false,
  })

  a = makeEnd('link-a')
  b = makeEnd('link-b')
  return { host: a, peer: b }
}

/**
 * Drives a mock peer over an in-memory link: the §9.2 handshake (auth →
 * announce → sdk). It takes NO SDK vocabulary — the test supplies the
 * message behavior, keeping this file free of any SDK names (§3).
 */
export function runMockPeer(peerEnd, { token, manifest, onSdk, heartbeatMs = 40, heartbeat = () => null }) {
  const seen = []

  const sendSdk = (key, msg) => peerEnd.send({ t: 'sdk', key, msg })

  peerEnd.onMessage((frame) => {
    seen.push(frame)
    if (frame.t === 'auth:ok') {
      peerEnd.send({ t: 'announce', manifest })
      return
    }
    if (frame.t === 'sdk') {
      onSdk?.(frame.key, frame.msg, msg => sendSdk(frame.key, msg))
    }
  })

  peerEnd.send({ t: 'auth', token })

  let timer = null
  if (heartbeatMs > 0) {
    timer = setInterval(() => {
      const announced = seen.some(frame => frame.t === 'announce:ok')
      if (!announced) {
        return
      }
      const primary = manifest.sdkKeys[0]
      const msg = heartbeat()
      if (msg) {
        sendSdk(primary, msg)
      }
    }, heartbeatMs)
    if (timer.unref) {
      timer.unref()
    }
  }

  return {
    seen,
    stop() {
      if (timer) {
        clearInterval(timer)
      }
      peerEnd.close()
    },
  }
}
