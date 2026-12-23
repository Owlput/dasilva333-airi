/**
 * Live values: one driver's in-memory state, versioned per key, in every window.
 * A value carries its version (wall time advanced past every version seen, writer id as tie-break), and a
 * receiver applies it only when strictly newer. One `BroadcastChannel` per driver per window; `sync(key)`
 * retransmits existing entries, so asking never outranks an editor.
 */
import type { HostSharedValueInterface } from '../contract/host-services'
import type { ModelDriverId } from '../contract/shared'

/** The wire revision of this module's messages. A message with another value is ignored, not decoded. */
export const SHARED_VALUE_WIRE_VERSION = 1

/** The channel one driver's live values travel on; the driver id is part of the address. */
export function sharedValueChannelName(driverId: ModelDriverId): string {
  return `airi:model-driver:${driverId}:shared`
}

/** One held value, as an exchange carries it; a `sync` retransmits this unchanged, so it is not a new write. */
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
  /** This write's version: wall time advanced past everything this window has seen; compared per key. */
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

/** The part of `BroadcastChannel` this module uses. */
export interface SharedValueChannel {
  postMessage: (message: SharedValueMessage) => void
  addEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  removeEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  /** Released when the hub is disposed; absent on a test double that needs none. */
  close?: () => void
}

/** Builds the channel for one driver, or `undefined` when this host has none. */
export type SharedValueChannelFactory = (driverId: ModelDriverId) => SharedValueChannel | undefined

/** The real channel, or `undefined` outside a browser window. */
function browserChannel(driverId: ModelDriverId): SharedValueChannel | undefined {
  // NOTICE: Node also defines `BroadcastChannel`; an open one would keep a suite's process alive.
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined')
    return undefined
  return new BroadcastChannel(sharedValueChannelName(driverId))
}

/** What a window's live-value hub is built from. */
export interface DriverSharedValueHubOptions {
  /** How a window's channel is obtained. Defaults to a real `BroadcastChannel` in a browser, none elsewhere. */
  channelFactory?: SharedValueChannelFactory
  /** This window's identity on the wire. Tests pin it; a window mints a random one. */
  writer?: string
  /** The clock a version is seeded from: wall time, so a late window can outrank values it never saw. */
  now?: () => number
  /** Reported when a value cannot be posted (not structured-cloneable); the local write still stands. */
  onError?: (error: unknown) => void
}

/** The window's live-value state, one per window and keyed by driver, shared by every handle. */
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

/** Rebuild an entry from a message; anything not shaped as this build wrote it is dropped. */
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

  return {
    value: entry.value,
    removed: entry.removed,
    version: entry.version,
    writer: entry.writer,
  }
}

/** Decode one wire message, or `undefined` when its revision or shape is not this build's. */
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
      ...(message.kind === 'set'
        ? { value: message.value }
        : {}),
      version: message.version,
      writer: message.writer,
    }
  }

  if (message.kind === 'sync') {
    // `null` is a requester that holds nothing; a missing entry is not the same thing and is refused.
    const entry = message.entry === null
      ? null
      : decodeEntry(message.entry)
    if (entry === undefined)
      return undefined
    return {
      v: SHARED_VALUE_WIRE_VERSION,
      kind: 'sync',
      key: message.key,
      entry,
    }
  }

  if (message.kind === 'report') {
    const entry = decodeEntry(message.entry)
    if (!entry)
      return undefined
    return {
      v: SHARED_VALUE_WIRE_VERSION,
      kind: 'report',
      key: message.key,
      entry,
    }
  }

  return undefined
}

/** The window's live-value hub: one version clock, one channel per driver. */
export function createDriverSharedValueHub(options: DriverSharedValueHubOptions = {}): DriverSharedValueHub {
  const factory = options.channelFactory ?? browserChannel
  const writerId = options.writer ?? Math.random().toString(36).slice(2)
  const now = options.now ?? Date.now
  const entries = new Map<string, SharedValueEntry>()
  const handlers = new Map<string, Set<(value: unknown) => void>>()
  const channels = new Map<string, SharedValueChannel | undefined>()
  const onError = options.onError

  const id = (driverId: string, key: string) => `${driverId}\u0000${key}`

  // Seeded from wall time so a late window's first write beats values it never received.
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
      // A value that cannot be cloned stays local; reported rather than swallowed.
      onError?.(error)
    }
  }

  /**
   * Adopt an entry only when it is newer than what this window holds; the one place the version rule runs.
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
        // A report retransmits an entry unchanged, so asking can never outrank an edit.
        const current = entries.get(id(driverId, message.key))
        if (current) {
          post(driverId, {
            v: SHARED_VALUE_WIRE_VERSION,
            kind: 'report',
            key: message.key,
            entry: { ...current },
          })
        }
        return
      }
      case 'report':
        apply(driverId, message.key, message.entry)
    }
  }

  function write(driverId: string, key: string, value: unknown, removed: boolean): void {
    clock = Math.max(clock, now()) + 1
    const version = clock
    entries.set(id(driverId, key), {
      value,
      removed,
      version,
      writer: writerId,
    })
    emit(driverId, key, removed ? undefined : value)

    post(driverId, {
      v: SHARED_VALUE_WIRE_VERSION,
      kind: removed ? 'remove' : 'set',
      key,
      ...(removed
        ? {}
        : { value }),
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
        entry: current
          ? { ...current }
          : null,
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
