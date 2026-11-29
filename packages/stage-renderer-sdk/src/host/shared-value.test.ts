/**
 * Live values: instant in this window, versioned across windows, never persisted (§9.1, P3-D28).
 *
 * The two windows here are two hubs on one fake bus, because the property under test is what happens between them:
 * a value arrives without a storage read, a newer write beats an older one, and two writes in the same tick leave both
 * windows holding the same value. A real `BroadcastChannel` is asynchronous, so the bus queues and is flushed
 * explicitly — a synchronous bus would hide the very race the version exists for.
 */
import type { SharedValueChannel, SharedValueMessage } from './shared-value'

import { describe, expect, it } from 'vitest'

import {
  createDriverSharedValue,
  createDriverSharedValueHub,
  sharedValueChannelName,
} from './shared-value'

const LIVE2D = 'ai.moeru.airi.live2d'
const OTHER = 'ai.moeru.airi.test.shared.other'

/**
 * A window-to-window bus with `BroadcastChannel`'s two relevant rules: the sender does not hear its own message, and
 * delivery is deferred until the run loop reaches it.
 */
function createBus() {
  const links: Array<{ deliver: (message: unknown) => void }> = []
  const pending: Array<{ from: { deliver: (message: unknown) => void }, message: unknown }> = []

  function channel(): SharedValueChannel {
    const listeners = new Set<(event: { data: unknown }) => void>()
    const link = {
      deliver(message: unknown) {
        for (const listener of [...listeners])
          listener({ data: message })
      },
    }
    links.push(link)

    return {
      postMessage(message) {
        pending.push({ from: link, message })
      },
      addEventListener(_type, listener) {
        listeners.add(listener)
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener)
      },
    }
  }

  return {
    channel,
    /**
     * Deliver everything posted so far, in order, and everything those deliveries post.
     *
     * Draining is what a real run loop does across turns; it matters for `sync`, whose reports are posted while the
     * request is being delivered. A report never posts another message, so the loop terminates.
     */
    flush() {
      while (pending.length > 0) {
        for (const entry of pending.splice(0)) {
          for (const target of links) {
            if (target !== entry.from)
              target.deliver(entry.message)
          }
        }
      }
    },
  }
}

type Bus = ReturnType<typeof createBus>

function createWindow(writer: string, bus: Bus, clock: () => number = () => 1_000) {
  const hub = createDriverSharedValueHub({ channelFactory: bus.channel, writer, now: clock })
  return { hub, value: createDriverSharedValue(hub, LIVE2D) }
}

describe('live values', () => {
  it('names the channel after the driver, so two drivers are two addresses', () => {
    expect(sharedValueChannelName(LIVE2D)).toBe('airi:model-driver:ai.moeru.airi.live2d:shared')
    expect(sharedValueChannelName(LIVE2D)).not.toBe(sharedValueChannelName(OTHER))
  })

  it('answers a local write synchronously and carries it to another window', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const stage = createWindow('window-b', bus)
    const seen: unknown[] = []
    stage.value.watch('settings.view', value => seen.push(value))

    settings.value.set('settings.view', { maxFps: 30, shadow: true })

    // No promise, no backend: this window has it before the next statement runs.
    expect(settings.value.get('settings.view')).toEqual({ maxFps: 30, shadow: true })
    expect(seen).toEqual([])

    bus.flush()
    expect(seen).toEqual([{ maxFps: 30, shadow: true }])
    expect(stage.value.get('settings.view')).toEqual({ maxFps: 30, shadow: true })
  })

  it('ignores a write older than the one the window already holds', () => {
    const bus = createBus()
    const window = createWindow('window-a', bus)
    window.value.set('settings.view', { maxFps: 30 })
    window.value.set('settings.view', { maxFps: 60 })

    const seen: unknown[] = []
    window.value.watch('settings.view', value => seen.push(value))

    // A stale encoder: a version this window has already moved past.
    bus.channel().postMessage({
      v: 1,
      kind: 'set',
      key: 'settings.view',
      value: { maxFps: 24 },
      version: 1,
      writer: 'window-z',
    })
    bus.flush()

    expect(window.value.get('settings.view')).toEqual({ maxFps: 60 })
    expect(seen).toEqual([])
  })

  it('resolves two writes made in the same tick to one winner in both windows', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const stage = createWindow('window-b', bus)
    const seenSettings: unknown[] = []
    const seenStage: unknown[] = []
    settings.value.watch('settings.view', value => seenSettings.push(value))
    stage.value.watch('settings.view', value => seenStage.push(value))

    // Both windows write before either hears the other, so both writes carry the same version — the case a value
    // without a version leaves permanently split. The higher writer id wins in both, not each window keeping its own.
    settings.value.set('settings.view', { maxFps: 30 })
    stage.value.set('settings.view', { maxFps: 60 })
    bus.flush()

    expect(settings.value.get('settings.view')).toEqual({ maxFps: 60 })
    expect(stage.value.get('settings.view')).toEqual({ maxFps: 60 })
    // The winner is the higher writer id, here the stage: this window applied its own 60, and the other window's 30
    // never reached it. The settings window saw its own 30 first and then the stage's 60 replaced it.
    expect(seenSettings).toEqual([{ maxFps: 30 }, { maxFps: 60 }])
    expect(seenStage).toEqual([{ maxFps: 60 }])
  })

  it('lets a window that opened late write above a value it never received', () => {
    const bus = createBus()
    let time = 1_000
    const early = createWindow('window-a', bus, () => time)
    early.value.set('settings.view', { maxFps: 30 })
    // A window that opened after that write was posted and before it was delivered: it holds nothing, has no history
    // to continue, and its first write must still be newer than the value it never saw.
    time += 10
    const late = createWindow('window-b', bus, () => time)
    late.value.set('settings.view', { maxFps: 60 })
    bus.flush()

    expect(early.value.get('settings.view')).toEqual({ maxFps: 60 })
    expect(late.value.get('settings.view')).toEqual({ maxFps: 60 })
  })

  it('lets a window that opened after the last write ask for the value', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    settings.value.set('settings.view', { maxFps: 30 })
    bus.flush()

    // Opened after that write was delivered: it holds nothing and never saw the message.
    const stage = createWindow('window-b', bus)
    const seen: unknown[] = []
    stage.value.watch('settings.view', value => seen.push(value))

    stage.value.sync('settings.view')
    bus.flush()

    expect(stage.value.get('settings.view')).toEqual({ maxFps: 30 })
    expect(seen).toEqual([{ maxFps: 30 }])
  })

  it('publishes the requester entry, so a peer that missed the write learns it', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    settings.value.set('settings.view', { maxFps: 60 })

    const stage = createWindow('window-b', bus)
    const seen: unknown[] = []
    stage.value.watch('settings.view', value => seen.push(value))

    // The holder asks; the request carries its entry, so the empty peer adopts it without a reply of its own.
    settings.value.sync('settings.view')
    bus.flush()

    expect(stage.value.get('settings.view')).toEqual({ maxFps: 60 })
    expect(seen).toEqual([{ maxFps: 60 }])
  })

  it('converges three windows that disagree, from one sync', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus, () => 1_000)
    const preview = createWindow('window-b', bus, () => 1_010)
    const stage = createWindow('window-c', bus, () => 1_020)

    // Three writes nobody has heard yet: 1001, 1011 and 1021. Only a sync can reconcile them.
    settings.value.set('settings.view', { maxFps: 24 })
    preview.value.set('settings.view', { maxFps: 30 })
    stage.value.set('settings.view', { maxFps: 60 })

    settings.value.sync('settings.view')
    bus.flush()

    expect(settings.value.get('settings.view')).toEqual({ maxFps: 60 })
    expect(preview.value.get('settings.view')).toEqual({ maxFps: 60 })
    expect(stage.value.get('settings.view')).toEqual({ maxFps: 60 })
  })

  it('does not re-apply or re-version a value the windows already agree on', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const stage = createWindow('window-b', bus)
    // Open the stage's channel first, so the write below really reaches both windows.
    stage.value.watch('settings.view', () => {})
    settings.value.set('settings.view', { maxFps: 30 })
    bus.flush()

    const seen: unknown[] = []
    settings.value.watch('settings.view', value => seen.push(value))
    stage.value.watch('settings.view', value => seen.push(value))

    settings.value.sync('settings.view')
    bus.flush()

    // Equal entries lose the comparison, so nothing is adopted, no watcher runs and no version was minted.
    expect(seen).toEqual([])
    expect(stage.value.get('settings.view')).toEqual({ maxFps: 30 })
  })

  it('carries a removal through the exchange as an ordinary entry', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const seen: unknown[] = []
    settings.value.watch('settings.view', value => seen.push(value))
    settings.value.set('settings.view', { maxFps: 30 })

    const peer = bus.channel()
    settings.value.sync('settings.view')
    bus.flush()

    // A peer that holds the removal reports the entry it has: same shape, version included.
    peer.postMessage({
      v: 1,
      kind: 'report',
      key: 'settings.view',
      entry: { removed: true, version: 2_000, writer: 'window-z' },
    })
    bus.flush()

    expect(settings.value.get('settings.view')).toBeUndefined()
    expect(seen).toEqual([{ maxFps: 30 }, undefined])
  })

  it('removes a value everywhere, and a later write still wins', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const stage = createWindow('window-b', bus)
    const seen: unknown[] = []
    stage.value.watch('settings.view', value => seen.push(value))

    settings.value.set('settings.view', { maxFps: 30 })
    bus.flush()
    settings.value.remove('settings.view')
    bus.flush()
    settings.value.set('settings.view', { maxFps: 60 })
    bus.flush()

    expect(stage.value.get('settings.view')).toEqual({ maxFps: 60 })
    // The removal is a value in the sequence, not the absence of one: the watcher sees it between the two writes.
    expect(seen).toEqual([{ maxFps: 30 }, undefined, { maxFps: 60 }])
  })

  it('drops a message from an incompatible wire revision or a broken shape', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const outsider = bus.channel()
    // Deliberately the shapes a future or broken build could send, which the typed API would not let a correct caller
    // produce. This is the decoder's guard, so the casts are the point of the case.
    const postRaw = (message: unknown) => outsider.postMessage(message as SharedValueMessage)

    // A future build's encoder. The version orders writes; the wire revision refuses a shape this build does not
    // know, which is the one thing a version cannot answer.
    postRaw({ v: 2, kind: 'set', key: 'settings.view', value: { maxFps: 60 }, version: 9, writer: 'z' })
    postRaw({ v: 1, kind: 'set', key: '', value: 1, version: 9, writer: 'z' })
    postRaw({ v: 1, kind: 'set', key: 'settings.view', value: 1, version: 0, writer: 'z' })
    postRaw({ v: 1, kind: 'set', key: 'settings.view', value: 1, version: 9 })
    postRaw({ v: 1, kind: 'nope', key: 'settings.view', value: 1, version: 9, writer: 'z' })
    postRaw('settings.view')
    bus.flush()

    expect(settings.value.get('settings.view')).toBeUndefined()
  })

  it('keeps two drivers in one window apart', () => {
    const bus = createBus()
    const hub = createDriverSharedValueHub({ channelFactory: bus.channel, writer: 'window-a' })
    const live2d = createDriverSharedValue(hub, LIVE2D)
    const other = createDriverSharedValue(hub, OTHER)
    const seen: unknown[] = []
    other.watch('settings.view', value => seen.push(value))

    live2d.set('settings.view', { maxFps: 30 })

    expect(live2d.get('settings.view')).toEqual({ maxFps: 30 })
    expect(other.get('settings.view')).toBeUndefined()
    expect(seen).toEqual([])
  })

  it('stops delivering after the subscription ends', () => {
    const bus = createBus()
    const settings = createWindow('window-a', bus)
    const seen: unknown[] = []
    const stop = settings.value.watch('settings.view', value => seen.push(value))

    settings.value.set('settings.view', { maxFps: 30 })
    stop()
    settings.value.set('settings.view', { maxFps: 60 })

    expect(seen).toEqual([{ maxFps: 30 }])
    // The value still lands: unsubscribing stops the notification, not the write.
    expect(settings.value.get('settings.view')).toEqual({ maxFps: 60 })
  })

  it('reports a value that cannot be posted, and keeps it live in this window', () => {
    const errors: unknown[] = []
    const hub = createDriverSharedValueHub({
      channelFactory: () => ({
        postMessage() {
          throw new Error('DataCloneError')
        },
        addEventListener() {},
        removeEventListener() {},
      }),
      writer: 'window-a',
      onError: error => errors.push(error),
    })
    const value = createDriverSharedValue(hub, LIVE2D)

    value.set('settings.view', { maxFps: 30 })

    expect(errors).toHaveLength(1)
    expect(value.get('settings.view')).toEqual({ maxFps: 30 })
  })
})
