/**
 * The web host's REAL storage path: the app's `local:` mount over IndexedDB.
 *
 * The other browser lanes prove the drivers against their own contract-shaped storage view. This lane proves the
 * pairing stage-web actually ships: `createRendererHostStorage(storage)` over the app's unstorage instance, whose
 * `local:` mount is `indexedDbDriver({ base: 'airi-local', lib: () => import('idb-keyval') })`.
 *
 * That loader is not a detail: unstorage 2 calls `import('idb-keyval')` from inside a Vite-ignored dynamic import,
 * which the dev server cannot resolve at runtime. The earlier `indexedDbDriver({ base: 'airi-local' })` looked fine
 * in every fake-backend suite and failed on the first real browser read. These tests never fake the backend — they
 * write through the app module and read the same values back after a fresh module instance (a second window's
 * shape, with its own unstorage instance) over the same IndexedDB store.
 */
import { storage } from '@proj-airi/stage-ui/database/storage'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createRendererHostStorage } from '../../../apps/stage-web/src/libs/model-drivers/storage'

const PREFIX = 'model-drivers.storage-lane.'
const RECORD = `${PREFIX}record`
const BYTES = `${PREFIX}bytes`

const payload = {
  schema: 'web-host-storage-lane',
  nested: {
    enabled: true,
    labels: ['one', 'two'],
  },
}
const bytes = new Uint8Array([0, 1, 2, 127, 128, 253, 254, 255])

async function clearLane(): Promise<void> {
  const { port } = createRendererHostStorage(storage)
  for (const key of await port.keys(PREFIX))
    await port.remove(key)
}

describe('the web host storage path', () => {
  beforeEach(clearLane)
  afterEach(clearLane)

  it('round-trips JSON and raw bytes through the app storage and scans only its prefix', async () => {
    const host = createRendererHostStorage(storage)

    await host.port.set(RECORD, payload)
    await host.port.setBytes(BYTES, bytes)
    await host.port.set(`${PREFIX}other`, 1)
    await host.port.set('model-drivers.other-lane.record', 2)

    expect(await host.port.get(RECORD)).toEqual(payload)
    expect(await host.port.get(`${PREFIX}missing`)).toBeUndefined()

    const read = await host.port.getBytes(BYTES)
    expect(read).toBeInstanceOf(Uint8Array)
    expect([...read!]).toEqual([...bytes])

    expect((await host.port.keys(PREFIX)).sort()).toEqual([BYTES, RECORD, `${PREFIX}other`].sort())

    await host.port.remove(RECORD)
    await host.port.remove(`${PREFIX}other`)
    await host.port.remove('model-drivers.other-lane.record')
  })

  it('is visible to a fresh unstorage instance over the same IndexedDB (the second-window shape)', async () => {
    const first = createRendererHostStorage(storage)
    await first.port.set(RECORD, payload)
    await first.port.setBytes(BYTES, bytes)

    // A fresh module instance re-runs `createStorage` + `indexedDbDriver` with the same `airi-local` base and
    // loader. That is what a second window does on boot; a memory port would see none of the values below.
    const url = new URL('../../../packages/stage-ui/src/database/storage.ts', import.meta.url)
    url.searchParams.set('window', String(Date.now()))
    const fresh = await import(/* @vite-ignore */ url.href) as typeof import('@proj-airi/stage-ui/database/storage')

    const second = createRendererHostStorage(fresh.storage)
    expect(await second.port.get(RECORD)).toEqual(payload)
    const secondBytes = await second.port.getBytes(BYTES)
    expect(secondBytes).toBeInstanceOf(Uint8Array)
    expect([...secondBytes!]).toEqual([...bytes])
    expect((await second.port.keys(PREFIX)).sort()).toEqual([BYTES, RECORD].sort())
  })
})
