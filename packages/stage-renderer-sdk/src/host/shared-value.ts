/**
 * Live values: one driver's in-memory state, in every window, versioned per key.
 *
 * `HostStorageInterface` is a record — durable, per window, written when the driver says so. This is the other half:
 * the value a control is moving right now. It never reaches IndexedDB, and reading it is synchronous, so a mount can
 * follow a drag at the pointer's rate instead of the backend's.
 *
 * **Why the value travels and not just a notification.** A notification ("re-read `settings.view`") is the better
 * message when the value is already durable: the receiver parses the record with the code it is running, a renamed
 * field cannot be replayed into a wrong one, and two concurrent writers converge. But an *uncommitted* value is in no
 * storage yet — there is nothing to re-read — so crossing the window boundary means posting the value. That is what
 * this port is for, and the version is what makes it safe.
 *
 * **The version is seeded from wall time and advanced past everything seen, with the writer as a tie-break.** A write
 * gets a version above every version this window has seen and above the current clock (`Date.now()` in a window), so a
 * window that opens late still writes a version newer than values it never received, while a window's own writes stay
 * strictly increasing even inside one millisecond. A receiver applies a write only when it is strictly newer. Two
 * windows writing in the same millisecond get the same version, and the higher writer id wins in *both* windows — they
 * converge on one value instead of each holding the other's copy until something forces a re-read. Without the
 * tie-break the two copies would be permanently divergent, which is exactly what the value-carrying design has to
 * avoid.
 *
 * **A window that missed a write can ask for it.** `sync(key)` posts a request carrying this window's entry (or
 * nothing), and every holder answers by broadcasting the entry it holds — the same value, the same version. No read
 * mints a version, so the exchange can only adopt entries that are already newer: one round converges every window
 * that receives the messages on the maximum, and a reader can never outrank an editor. The request and report kinds
 * are additive to the wire revision; a build that predates them drops the unknown kind, so a sync against it is a
 * no-op rather than a fault.
 *
 * **The wire carries a revision of its own.** The values are driver-shaped, so a message written by a build whose
 * shapes moved must be dropped rather than half-applied: `v` is checked before any field is trusted. The version
 * orders writes; the revision refuses an incompatible encoder. They answer different questions, and a build change
 * needs the second one even though the first is present.
 *
 * **One channel per driver per window.** A channel is an address, and a driver's live values are not another driver's
 * (P1-D19). A window that has opened no channel for a driver never posts one, and a Node process opens none at all:
 * `BroadcastChannel` exists there but has no second window, and keeping one open would keep the process alive.
 *
 * **No echo, no loop.** `BroadcastChannel` does not deliver a message to the object that posted it, and a received
 * message is applied without being re-posted, so a write cannot bounce between windows.
 *
 * The whole lifecycle of one value — creation, first write, delivery, the version comparison, removal, the driver's
 * commit, a late-joining window, disposal, and every way a message is refused — is documented in
 * `SHARED-VALUES.md` beside this package.
 */
import type { HostSharedValueInterface } from '../contract/host-services'
import type { ModelDriverId } from '../contract/shared'

/** The wire revision of this module's messages. A message with another value is ignored, not decoded. */
export const SHARED_VALUE_WIRE_VERSION = 1

/**
 * The channel one driver's live values travel on.
 *
 * The driver id is part of the address, so two drivers cannot decode each other's values even in the same window.
 */
export function sharedValueChannelName(driverId: ModelDriverId): string {
  return `airi:model-driver:${driverId}:shared`
}

/** One held value, as an exchange carries it. A `sync` retransmits this unchanged, so it is not a new write. */
export interface SharedValueEntry {
  /** The value; absent on a removal. */
  value?: unknown
  removed: boolean
  version: number
  writer: string
}

/** A write: the message a `set` or `remove` posts. */
export interface SharedValueWriteMessage {
  /** Wire revision — see `SHARED_VALUE_WIRE_VERSION`. */
  v: number
  kind: 'set' | 'remove'
  key: string
  /** Present for `set` only. Never trusted for `remove`. */
  value?: unknown
  /** Version of this write: wall time, advanced past everything this window has seen. Compared per key. */
  version: number
  /** Which window wrote it, so two writes with one version resolve the same way everywhere. */
  writer: string
}

/** A request: `sync(key)` posting what the caller holds, or `null` when it holds nothing. */
export interface SharedValueSyncMessage {
  v: number
  kind: 'sync'
  key: string
  entry: SharedValueEntry | null
}

/** A response: a holder retransmitting the entry it has, unchanged. */
export interface SharedValueReportMessage {
  v: number
  kind: 'report'
  key: string
  entry: SharedValueEntry
}

/** One live value, as it crosses a window boundary. */
export type SharedValueMessage = SharedValueWriteMessage | SharedValueSyncMessage | SharedValueReportMessage

/** The part of `BroadcastChannel` this module uses, so a test can hand in a pair of channels. */
export interface SharedValueChannel {
  postMessage: (message: SharedValueMessage) => void
  addEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  removeEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  /** Released when the hub is disposed; absent on a test double that needs none. */
  close?: () => void
}

export type SharedValueChannelFactory = (driverId: ModelDriverId) => SharedValueChannel | undefined

/**
 * The real channel, or `undefined` outside a browser window.
 *
 * The guard is load-bearing for the Node suites: `BroadcastChannel` is a global in Node too, and an instance would
 * keep the process alive waiting for a message another process will never send.
 */
function browserChannel(driverId: ModelDriverId): SharedValueChannel | undefined {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined')
    return undefined
  return new BroadcastChannel(sharedValueChannelName(driverId))
}

export interface DriverSharedValueHubOptions {
  /** How a window's channel is obtained. Defaults to a real `BroadcastChannel` in a browser, none elsewhere. */
  channelFactory?: SharedValueChannelFactory
  /** This window's identity on the wire. Tests pin it; a window mints a random one. */
  writer?: string
  /**
   * The clock a version is seeded from.
   *
   * Wall time, because a version has to order writes made by a window that never saw the ones before it — a window
   * that opens while another is dragging holds no value and no history to continue. A suite pins it so two windows can
   * be put in one millisecond on purpose.
   */
  now?: () => number
  /** Reported when a value cannot be posted (not structured-cloneable). The local write still stands. */
  onError?: (error: unknown) => void
}

/**
 * The window's live-value state, shared by every handle the driver holds in it.
 *
 * Per window and keyed by driver, exactly like the storage hub: a driver gets one handle per mount, panel and picker,
 * and a write through one must reach the others in the same window. A facade built per handle would split them.
 */
export interface DriverSharedValueHub {
  get: (driverId: string, key: string) => unknown | undefined
  set: (driverId: string, key: string, value: unknown) => void
  remove: (driverId: string, key: string) => void
  /** Ask every window holding this key to report its entry; see `HostSharedValueInterface.sync`. */
  sync: (driverId: string, key: string) => void
  subscribe: (driverId: string, key: string, handler: (value: unknown) => void) => () => void
  /** Close every channel this window opened. */
  dispose: () => void
}

/**
 * A message is trusted only when every field it needs is the shape this build wrote.
 *
 * Rebuilt rather than passed through, so a stray field cannot reach a receiver, and a message from an incompatible
 * encoder is dropped before its key is even read.
 */
function decodeEntry(value: unknown): SharedValueEntry | undefined {
  if (!value || typeof value !== 'object')
    return undefined

  const entry = value as Record<string, unknown>
  if (typeof entry.version !== 'number' || !Number.isInteger(entry.version) || entry.version < 1)
    return undefined
  if (typeof entry.writer !== 'string' || entry.writer.length === 0)
    return undefined
  if (typeof entry.removed !== 'boolean')
    return undefined

  return { value: entry.value, removed: entry.removed, version: entry.version, writer: entry.writer }
}

function decode(data: unknown): SharedValueMessage | undefined {
  if (!data || typeof data !== 'object')
    return undefined

  const message = data as Record<string, unknown>
  if (message.v !== SHARED_VALUE_WIRE_VERSION)
    return undefined
  if (typeof message.key !== 'string' || message.key.length === 0)
    return undefined

  if (message.kind === 'set' || message.kind === 'remove') {
    if (typeof message.version !== 'number' || !Number.isInteger(message.version) || message.version < 1)
      return undefined
    if (typeof message.writer !== 'string' || message.writer.length === 0)
      return undefined

    return {
      v: SHARED_VALUE_WIRE_VERSION,
      kind: message.kind,
      key: message.key,
      // A removal carries no value: whatever a stale build put beside it is dropped here.
      ...(message.kind === 'set' ? { value: message.value } : {}),
      version: message.version,
      writer: message.writer,
    }
  }

  if (message.kind === 'sync') {
    // `null` is a requester that holds nothing; a missing entry is not the same thing and is refused.
    const entry = message.entry === null ? null : decodeEntry(message.entry)
    if (entry === undefined)
      return undefined
    return { v: SHARED_VALUE_WIRE_VERSION, kind: 'sync', key: message.key, entry }
  }

  if (message.kind === 'report') {
    const entry = decodeEntry(message.entry)
    if (!entry)
      return undefined
    return { v: SHARED_VALUE_WIRE_VERSION, kind: 'report', key: message.key, entry }
  }

  return undefined
}

export function createDriverSharedValueHub(options: DriverSharedValueHubOptions = {}): DriverSharedValueHub {
  const factory = options.channelFactory ?? browserChannel
  const writerId = options.writer ?? Math.random().toString(36).slice(2)
  const now = options.now ?? Date.now
  const entries = new Map<string, SharedValueEntry>()
  const handlers = new Map<string, Set<(value: unknown) => void>>()
  const channels = new Map<string, SharedValueChannel | undefined>()
  const onError = options.onError

  const id = (driverId: string, key: string) => `${driverId}\u0000${key}`

  /**
   * The window's version clock.
   *
   * Seeded from wall time rather than from zero, which is what makes a late joiner's first write beat values it never
   * received; every write and every accepted entry moves it forward, so it never goes backwards inside a window.
   */
  let clock = now()

  function emit(driverId: string, key: string, value: unknown): void {
    const bucket = handlers.get(id(driverId, key))
    if (!bucket)
      return
    for (const handler of [...bucket]) {
      try {
        handler(value)
      }
      catch {
        // One bad watcher must not stop its siblings, and must not break the write that fired it.
      }
    }
  }

  function channelFor(driverId: string): SharedValueChannel | undefined {
    if (channels.has(driverId))
      return channels.get(driverId)
    const created = factory(driverId)
    created?.addEventListener('message', event => receive(driverId, event.data))
    channels.set(driverId, created)
    return created
  }

  function post(driverId: string, message: SharedValueMessage): void {
    const channel = channelFor(driverId)
    if (!channel)
      return
    try {
      channel.postMessage(message)
    }
    catch (error) {
      // A value that cannot be cloned stays live in this window; the other windows simply never hear it. Reported
      // rather than swallowed, because a silent half-update is worse than a loud one.
      onError?.(error)
    }
  }

  /**
   * Adopt an entry unless this window already holds something newer.
   *
   * The single place the version rule is applied: a write, a report and a sync's own entry all arrive here. A version
   * seen in any of them moves the clock, so this window's next write beats a value it merely saw.
   */
  function apply(driverId: string, key: string, incoming: SharedValueEntry): boolean {
    clock = Math.max(clock, incoming.version)

    const slot = id(driverId, key)
    const current = entries.get(slot)
    const newer = !current
      || incoming.version > current.version
      || (incoming.version === current.version && incoming.writer > current.writer)
    if (!newer)
      return false

    entries.set(slot, { ...incoming })
    emit(driverId, key, incoming.removed ? undefined : incoming.value)
    return true
  }

  function receive(driverId: string, data: unknown): void {
    const message = decode(data)
    if (!message)
      return

    switch (message.kind) {
      case 'set':
        apply(driverId, message.key, {
          value: message.value,
          removed: false,
          version: message.version,
          writer: message.writer,
        })
        return
      case 'remove':
        apply(driverId, message.key, { removed: true, version: message.version, writer: message.writer })
        return
      case 'sync': {
        if (message.entry)
          apply(driverId, message.key, message.entry)
        // Answer with what this window holds, unchanged. A report is a retransmission, not a new write, so asking can
        // never outrank an edit; a request and its reports carry the same versions the entries already had.
        const current = entries.get(id(driverId, message.key))
        if (current)
          post(driverId, { v: SHARED_VALUE_WIRE_VERSION, kind: 'report', key: message.key, entry: { ...current } })
        return
      }
      case 'report':
        apply(driverId, message.key, message.entry)
    }
  }

  function write(driverId: string, key: string, value: unknown, removed: boolean): void {
    clock = Math.max(clock, now()) + 1
    const version = clock
    entries.set(id(driverId, key), { value, removed, version, writer: writerId })
    emit(driverId, key, removed ? undefined : value)

    post(driverId, {
      v: SHARED_VALUE_WIRE_VERSION,
      kind: removed ? 'remove' : 'set',
      key,
      ...(removed ? {} : { value }),
      version,
      writer: writerId,
    })
  }

  return {
    get(driverId, key) {
      const entry = entries.get(id(driverId, key))
      if (!entry || entry.removed)
        return undefined
      return entry.value
    },
    set(driverId, key, value) {
      write(driverId, key, value, false)
    },
    remove(driverId, key) {
      // The entry stays, so its version keeps ordering later writes; only its value is gone.
      write(driverId, key, undefined, true)
    },
    sync(driverId, key) {
      const current = entries.get(id(driverId, key))
      // `null` when this window holds nothing: it asks, and cannot overwrite anyone by asking.
      post(driverId, {
        v: SHARED_VALUE_WIRE_VERSION,
        kind: 'sync',
        key,
        entry: current ? { ...current } : null,
      })
    },
    subscribe(driverId, key, handler) {
      // Opening the channel on subscribe is what lets a window that writes nothing still receive.
      channelFor(driverId)
      const slot = id(driverId, key)
      const bucket = handlers.get(slot) ?? new Set()
      bucket.add(handler)
      handlers.set(slot, bucket)
      return () => {
        bucket.delete(handler)
        if (bucket.size === 0)
          handlers.delete(slot)
      }
    },
    dispose() {
      for (const channel of channels.values())
        channel?.close?.()
      channels.clear()
      handlers.clear()
      entries.clear()
    },
  }
}

/** One driver's facade over the window's hub. Every handle of one driver in one window behaves the same. */
export function createDriverSharedValue(
  hub: DriverSharedValueHub,
  driverId: ModelDriverId,
): HostSharedValueInterface {
  return {
    get: <T>(key: string) => hub.get(driverId, key) as T | undefined,
    set: <T>(key: string, value: T) => {
      hub.set(driverId, key, value)
    },
    remove: (key: string) => {
      hub.remove(driverId, key)
    },
    sync: (key: string) => {
      hub.sync(driverId, key)
    },
    watch: <T>(key: string, handler: (value: T | undefined) => void) =>
      hub.subscribe(driverId, key, value => handler(value as T | undefined)),
  }
}
