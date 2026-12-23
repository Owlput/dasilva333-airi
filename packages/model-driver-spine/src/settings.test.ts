/**
 * The view settings record (P3-D28) and its normalization.
 *
 * The assertions that matter are the port discipline, not the key name: a preview is live and unpersisted, a
 * commit writes what was live, a read prefers live over stored, and a watch skips removals. The clamp rules
 * are the storage side of "a hand-restored backup must not crash the view".
 */
import type { HostSharedValueInterface, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { describe, expect, it } from 'vitest'

import {
  commitViewSettings,
  DEFAULT_VIEW_SETTINGS,
  normalizeViewSettings,
  previewViewSettings,
  readViewSettings,
  SPINE_FRAME_CAPS,
  VIEW_SETTINGS_KEY,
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

describe('normalizeViewSettings', () => {
  it('falls back to defaults for junk input', () => {
    expect(normalizeViewSettings(undefined)).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings('nope')).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings({ renderScale: Number.NaN })).toEqual(DEFAULT_VIEW_SETTINGS)
  })

  it('clamps the numeric knobs into the ranges the view needs', () => {
    const clamped = normalizeViewSettings({ maxFps: 1000, renderScale: 9, mixDuration: -1 })
    expect(clamped.maxFps).toBe(240)
    expect(clamped.renderScale).toBe(2)
    expect(clamped.mixDuration).toBe(0)
  })

  it('rounds the frame cap (a schedule, not a float)', () => {
    expect(normalizeViewSettings({ maxFps: 29.6 }).maxFps).toBe(30)
  })

  it('keeps explicit non-defaults (a stored zero is uncapped or instant-mix, not absent)', () => {
    expect(normalizeViewSettings({ maxFps: 0 }).maxFps).toBe(0)
    expect(normalizeViewSettings({ mixDuration: 0 }).mixDuration).toBe(0)
  })
})

describe('the frame-cap list', () => {
  it('offers uncapped plus the legacy ladder', () => {
    expect([...SPINE_FRAME_CAPS]).toEqual([0, 24, 30, 60])
  })
})

describe('the two-port discipline', () => {
  it('preview publishes live and writes nothing to storage', () => {
    const store = fakeStore()
    const next = previewViewSettings(store, DEFAULT_VIEW_SETTINGS, { maxFps: 24 })
    expect(next.maxFps).toBe(24)
    expect(store.sharedValue.live.get(VIEW_SETTINGS_KEY)).toEqual(next)
    expect(store.storage.rows.has(VIEW_SETTINGS_KEY)).toBe(false)
  })

  it('commit writes exactly what is live, normalized', async () => {
    const store = fakeStore()
    store.sharedValue.set(VIEW_SETTINGS_KEY, { ...DEFAULT_VIEW_SETTINGS, renderScale: 9 })
    await commitViewSettings(store)
    expect(store.storage.rows.get(VIEW_SETTINGS_KEY)).toEqual(normalizeViewSettings({ ...DEFAULT_VIEW_SETTINGS, renderScale: 9 }))
  })

  it('commit with nothing live is a no-op', async () => {
    const store = fakeStore()
    await commitViewSettings(store)
    expect(store.storage.rows.has(VIEW_SETTINGS_KEY)).toBe(false)
  })

  it('read prefers the live value over the stored one', async () => {
    const store = fakeStore()
    await store.storage.set(VIEW_SETTINGS_KEY, { ...DEFAULT_VIEW_SETTINGS, maxFps: 60 })
    store.sharedValue.set(VIEW_SETTINGS_KEY, { ...DEFAULT_VIEW_SETTINGS, maxFps: 24 })
    expect((await readViewSettings(store)).maxFps).toBe(24)
  })

  it('read falls back to storage, then to defaults', async () => {
    const store = fakeStore()
    expect(await readViewSettings(store)).toEqual(DEFAULT_VIEW_SETTINGS)
    await store.storage.set(VIEW_SETTINGS_KEY, { mixDuration: 0.5 })
    expect((await readViewSettings(store)).mixDuration).toBe(0.5)
  })

  it('write does preview and commit in one step', async () => {
    const store = fakeStore()
    const next = await writeViewSettings(store, DEFAULT_VIEW_SETTINGS, { maxFps: 30 })
    expect(next.maxFps).toBe(30)
    expect(store.storage.rows.get(VIEW_SETTINGS_KEY)).toEqual(next)
  })

  it('watch delivers updates and skips removals', () => {
    const store = fakeStore()
    const seen: unknown[] = []
    watchViewSettings(store, value => seen.push(value))
    store.sharedValue.set(VIEW_SETTINGS_KEY, { ...DEFAULT_VIEW_SETTINGS, renderScale: 0.5 })
    store.sharedValue.remove(VIEW_SETTINGS_KEY)
    expect(seen).toHaveLength(1)
    expect((seen[0] as { renderScale: number }).renderScale).toBe(0.5)
  })
})
