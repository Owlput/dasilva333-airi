/**
 * The two-port view settings (P3-D28) and their caps.
 *
 * The assertions that matter are the port discipline, not the key name: a preview is live and unpersisted, a
 * commit writes what was live, a read prefers live over stored, and a watch skips removals. The normalization
 * rules — cap snapping, boolean coercion — are the storage side of "a hand-restored backup must not crash the
 * view", so they are tested here rather than at every call site.
 */
import type { HostSharedValueInterface, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { describe, expect, it } from 'vitest'

import {
  commitViewSettings,
  DEFAULT_VIEW_SETTINGS,
  normalizeViewSettings,
  previewViewSettings,
  readViewSettings,
  VIEW_SETTINGS_KEY,
  VRM_FRAME_CAPS,
  watchViewSettings,
  writeViewSettings,
} from './settings'

interface FakeStore {
  storage: HostStorageInterface & { rows: Map<string, unknown> }
  sharedValue: HostSharedValueInterface & { live: Map<string, unknown> }
  watched: Array<(value: unknown) => void>
}

function fakeStore(): FakeStore {
  const rows = new Map<string, unknown>()
  const storage = {
    rows,
    async get<T>(key: string) {
      return rows.get(key) as T | undefined
    },
    async set(key: string, value: unknown) {
      rows.set(key, value)
    },
    async getBytes(key: string) {
      const value = rows.get(key)
      return value instanceof Uint8Array
        ? value
        : undefined
    },
    async setBytes(key: string, value: Uint8Array) {
      rows.set(key, value)
    },
    async keys() {
      return [
        ...rows.keys(),
      ]
    },
    watch<T>(_key: string, _handler: (value: T | undefined) => void) {
      // Live edits ride `sharedValue` in these suites; the storage-event channel is never what they assert.
      return () => {}
    },
    async remove(key: string) {
      rows.delete(key)
    },
  }
  const live = new Map<string, unknown>()
  const watched: Array<(value: unknown) => void> = []
  return {
    storage,
    watched,
    sharedValue: {
      live,
      get<T>(key: string) {
        return live.get(key) as T | undefined
      },
      set(key: string, value: unknown) {
        live.set(key, value)
        for (const handler of [...watched])
          handler(live.get(key))
      },
      remove(key: string) {
        live.delete(key)
        for (const handler of [...watched])
          handler(undefined)
      },
      watch<T>(_key: string, handler: (value: T | undefined) => void) {
        const wrapped = (value: unknown) => handler(value as T | undefined)
        watched.push(wrapped)
        return () => {
          const index = watched.indexOf(wrapped)
          if (index >= 0)
            watched.splice(index, 1)
        }
      },
      sync() {},
    },
  }
}

describe('vrm view settings', () => {
  it('normalizes: snaps caps, coerces booleans, clamps, and defaults on garbage', () => {
    expect(normalizeViewSettings(undefined)).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings({ maxFps: 44 })).toEqual({ ...DEFAULT_VIEW_SETTINGS, maxFps: 44 })
    expect(normalizeViewSettings({ maxFps: -5 })).toEqual({ ...DEFAULT_VIEW_SETTINGS, maxFps: 0 })
    expect(normalizeViewSettings({ maxFps: 5000 })).toEqual({ ...DEFAULT_VIEW_SETTINGS, maxFps: 240 })
    expect(normalizeViewSettings({ autoBlink: 'yes' })).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings({ autoBlink: false }).autoBlink).toBe(false)
  })

  it('keeps the shipped caps representable', () => {
    for (const cap of VRM_FRAME_CAPS)
      expect(normalizeViewSettings({ maxFps: cap }).maxFps).toBe(cap)
  })

  it('previews without touching the backend and commits what was live', async () => {
    const store = fakeStore()
    const next = previewViewSettings(store, DEFAULT_VIEW_SETTINGS, { maxFps: 24 })
    expect(next.maxFps).toBe(24)
    expect(store.storage.rows.size).toBe(0) // preview never persists

    await commitViewSettings(store)
    expect(store.storage.rows.get(VIEW_SETTINGS_KEY)).toMatchObject({ maxFps: 24 })
  })

  it('commits nothing when nothing was previewed', async () => {
    const store = fakeStore()
    await store.storage.set(VIEW_SETTINGS_KEY, { maxFps: 30, autoBlink: true, mouseTracking: true })
    await commitViewSettings(store)
    expect(store.storage.rows.get(VIEW_SETTINGS_KEY)).toMatchObject({ maxFps: 30 })
  })

  it('prefers live over stored on read', async () => {
    const store = fakeStore()
    await store.storage.set(VIEW_SETTINGS_KEY, { maxFps: 30, autoBlink: true, mouseTracking: true })
    store.sharedValue.set(VIEW_SETTINGS_KEY, { maxFps: 0, autoBlink: false, mouseTracking: true })
    const settings = await readViewSettings(store)
    expect(settings.maxFps).toBe(0)
    expect(settings.autoBlink).toBe(false)
  })

  it('writes both ports in one step for a discrete control', async () => {
    const store = fakeStore()
    await writeViewSettings(store, DEFAULT_VIEW_SETTINGS, { autoBlink: false })
    expect(store.storage.rows.get(VIEW_SETTINGS_KEY)).toMatchObject({ autoBlink: false })
    expect(store.sharedValue.live.get(VIEW_SETTINGS_KEY)).toMatchObject({ autoBlink: false })
  })

  it('delivers updates to a watcher and skips the removal', async () => {
    const store = fakeStore()
    const seen: unknown[] = []
    const unsubscribe = watchViewSettings(store, value => seen.push(value))
    store.sharedValue.set(VIEW_SETTINGS_KEY, { maxFps: 60, autoBlink: true, mouseTracking: true })
    store.sharedValue.remove(VIEW_SETTINGS_KEY)
    expect(seen).toHaveLength(1)
    unsubscribe()
    store.sharedValue.set(VIEW_SETTINGS_KEY, { maxFps: 24, autoBlink: true, mouseTracking: true })
    expect(seen).toHaveLength(1)
  })
})
