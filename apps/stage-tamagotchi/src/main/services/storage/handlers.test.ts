import type { StorageHandlerControl, StorageInvokeSender } from './handlers'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/broadcast-channel'
import { afterEach, describe, expect, it } from 'vitest'

import {
  electronStorageAcquireHandle,
  electronStorageClear,
  electronStorageCommit,
  electronStorageLimits,
  electronStorageList,
  electronStorageRead,
  electronStorageReadChanges,
  electronStorageReleaseHandle,
  electronStorageSnapshot,
} from '../../../shared/storage-eventa'
import { registerStorageHandlers, resolveStorageIpcSender } from './handlers'

const cleanup: Array<() => void> = []
let sequence = 0

afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse())
    dispose()
})

function openChannel() {
  const name = `storage-handlers-${++sequence}-${crypto.randomUUID()}`
  const main = createContext(new BroadcastChannel(name), { closeOnDispose: true })
  const renderer = createContext(new BroadcastChannel(name), { closeOnDispose: true })
  cleanup.push(() => main.dispose(), () => renderer.dispose())
  return { main: main.context, renderer: renderer.context }
}

function createControl() {
  const calls: Array<{ method: string, args: unknown[] }> = []
  const record = (method: string, args: unknown[]) => calls.push({ method, args })
  const control: StorageHandlerControl = {
    acquireHandle: async (...args) => {
      record('acquireHandle', args)
      return { outcome: 'ok', handleId: 'handle-1' }
    },
    releaseHandle: async (...args) => {
      record('releaseHandle', args)
      return { outcome: 'ok' }
    },
    read: async (...args) => {
      record('read', args)
      return { outcome: 'not-found', reason: 'never-written' }
    },
    list: async (...args) => {
      record('list', args)
      return { outcome: 'ok', sequence: 0, entries: [] }
    },
    snapshot: async (...args) => {
      record('snapshot', args)
      return {
        outcome: 'ok',
        sequence: 0,
        cursor: 'cursor',
        entries: [],
      }
    },
    commit: async (...args) => {
      record('commit', args)
      return { outcome: 'committed', sequence: 1, revisions: {} }
    },
    clear: async (...args) => {
      record('clear', args)
      return { outcome: 'committed', sequence: 1, revisions: {} }
    },
    readChanges: async (...args) => {
      record('readChanges', args)
      return { outcome: 'ok', records: [], cursor: 'cursor' }
    },
    limits: async (...args) => {
      record('limits', args)
      return {
        outcome: 'ok',
        limits: {
          maxRecordBytes: null,
          maxChangeSetBytes: null,
          capacityBytes: null,
          available: true,
        },
      }
    },
  }
  return { calls, control }
}

describe('storage IPC handlers', () => {
  it('refuses an invoke with no attributable sender before calling the control', async () => {
    const { main, renderer } = openChannel()
    const { calls, control } = createControl()
    let sender: StorageInvokeSender | undefined
    registerStorageHandlers({
      context: main,
      control,
      resolveSender: () => sender,
    })

    expect(await defineInvoke(renderer, electronStorageAcquireHandle)({ namespaceId: 'offered' })).toEqual({ outcome: 'denied' })
    expect(await defineInvoke(renderer, electronStorageRead)({ handleId: 'handle-1', key: 'key' })).toEqual({ outcome: 'denied' })
    expect(calls).toEqual([])
  })

  it('maps every operation with the sender window, never a payload window', async () => {
    const { main, renderer } = openChannel()
    const { calls, control } = createControl()
    const sender: StorageInvokeSender = { windowId: 'w7', tag: 7 }
    registerStorageHandlers({
      context: main,
      control,
      resolveSender: () => sender,
    })

    expect(await defineInvoke(renderer, electronStorageAcquireHandle)({ namespaceId: 'offered' })).toEqual({ outcome: 'ok', handleId: 'handle-1' })
    expect(calls.at(-1)).toEqual({
      method: 'acquireHandle',
      args: ['w7', 'offered'],
    })

    expect(await defineInvoke(renderer, electronStorageRead)({ handleId: 'handle-1', key: 'key' }))
      .toEqual({ outcome: 'not-found', reason: 'never-written' })
    expect(calls.at(-1)).toEqual({
      method: 'read',
      args: ['w7', 'handle-1', 'key'],
    })

    const changeSet = {
      puts: [
        {
          key: 'key',
          value: new Uint8Array([1, 2]),
        },
      ],
    }
    expect(await defineInvoke(renderer, electronStorageCommit)({ handleId: 'handle-1', changeSet }))
      .toMatchObject({ outcome: 'committed' })
    expect(calls.at(-1)).toEqual({
      method: 'commit',
      args: ['w7', 'handle-1', changeSet],
    })

    expect(await defineInvoke(renderer, electronStorageList)({ handleId: 'handle-1' })).toMatchObject({ outcome: 'ok' })
    expect(calls.at(-1)).toEqual({
      method: 'list',
      args: ['w7', 'handle-1'],
    })

    expect(await defineInvoke(renderer, electronStorageSnapshot)({ handleId: 'handle-1' })).toMatchObject({ outcome: 'ok' })
    expect(calls.at(-1)).toEqual({
      method: 'snapshot',
      args: ['w7', 'handle-1'],
    })

    expect(await defineInvoke(renderer, electronStorageClear)({ handleId: 'handle-1' })).toMatchObject({ outcome: 'committed' })
    expect(calls.at(-1)).toEqual({
      method: 'clear',
      args: ['w7', 'handle-1'],
    })

    expect(await defineInvoke(renderer, electronStorageReadChanges)({
      handleId: 'handle-1',
      cursor: 'cursor',
      options: { limit: 3 },
    }))
      .toMatchObject({ outcome: 'ok' })
    expect(calls.at(-1)).toEqual({
      method: 'readChanges',
      args: [
        'w7',
        'handle-1',
        'cursor',
        { limit: 3 },
      ],
    })

    expect(await defineInvoke(renderer, electronStorageLimits)({ handleId: 'handle-1' })).toMatchObject({ outcome: 'ok' })
    expect(calls.at(-1)).toEqual({
      method: 'limits',
      args: ['w7', 'handle-1'],
    })

    expect(await defineInvoke(renderer, electronStorageReleaseHandle)({ handleId: 'handle-1' })).toEqual({ outcome: 'ok' })
    expect(calls.at(-1)).toEqual({
      method: 'releaseHandle',
      args: ['w7', 'handle-1'],
    })
  })

  it('rejects malformed requests before they reach the control', async () => {
    const { main, renderer } = openChannel()
    const { calls, control } = createControl()
    registerStorageHandlers({
      context: main,
      control,
      resolveSender: () => ({ windowId: 'w7', tag: 7 }),
    })

    const acquire = defineInvoke(renderer, electronStorageAcquireHandle)
    const read = defineInvoke(renderer, electronStorageRead)
    const commit = defineInvoke(renderer, electronStorageCommit)
    const readChanges = defineInvoke(renderer, electronStorageReadChanges)

    expect(await acquire({ namespaceId: '' })).toEqual({ outcome: 'invalid-request' })
    expect(await read({ handleId: 'handle-1' } as never)).toEqual({ outcome: 'invalid-request' })
    expect(await commit({ handleId: 'handle-1', changeSet: null } as never)).toEqual({ outcome: 'invalid-request' })
    expect(await readChanges({
      handleId: 'handle-1',
      cursor: 'cursor',
      options: { limit: 'three' },
    } as never))
      .toEqual({ outcome: 'invalid-request' })
    expect(calls).toEqual([])
  })

  it('extracts only Electron raw sender metadata', () => {
    const sender = {
      id: 7,
      isDestroyed: () => false,
    }
    expect(resolveStorageIpcSender({
      raw: {
        ipcMainEvent: { sender },
      },
    })).toBe(sender)
    expect(resolveStorageIpcSender({ sender })).toBeUndefined()
    expect(resolveStorageIpcSender(undefined)).toBeUndefined()
  })
})
