import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { PlatformInstance } from '@proj-airi/platform'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { createPlatformInstance } from '@proj-airi/platform'
import { BrowserWindow, ipcMain } from 'electron'

import {
  electronPlatformIncoming,
  electronPlatformListPeers,
  electronPlatformRegister,
  electronPlatformWireRequest,
} from '../../../shared/eventa'
import {
  AIRI_PLATFORM_ID,
  AIRI_PLATFORM_MASTER_INSTANCE_ID,
  rendererPlatformInstanceId,
} from '../../../shared/platform'
import { onAppBeforeQuit } from '../../libs/bootkit/lifecycle'
import { createPlatformIpcBroker, createPlatformIpcBrokerTransport } from './ipc-transport'

type MainEventContext = ReturnType<typeof createContext>['context']

interface RendererRegistration {
  dispose: () => void
}

function ipcSender(options?: { raw?: ElectronMainEmitOptions['raw'] }) {
  return options?.raw?.ipcMainEvent?.sender
}

/**
 * The desktop's RFC 0011 composition: one explicit master in main and one slave in every
 * renderer window. Wire traffic crosses the existing typed Eventa boundary; main derives
 * the caller's instance from the sending webContents.
 */
export async function setupDesktopPlatform(context: MainEventContext): Promise<PlatformInstance> {
  const broker = createPlatformIpcBroker()
  const registrations = new Map<string, RendererRegistration>()
  const instance = createPlatformInstance({
    platformId: AIRI_PLATFORM_ID,
    instanceId: AIRI_PLATFORM_MASTER_INSTANCE_ID,
    role: 'master',
    transport: createPlatformIpcBrokerTransport(broker, AIRI_PLATFORM_MASTER_INSTANCE_ID),
  })

  let startPromise: Promise<void> = Promise.resolve()

  function releaseRenderer(instanceId: string, notify: boolean) {
    const registration = registrations.get(instanceId)
    if (!registration)
      return
    registrations.delete(instanceId)
    registration.dispose()
    if (notify) {
      // A destroyed webContents is the boundary telling main that the caller's scope has
      // ended. Deliver its leave without waiting for a renderer that no longer exists.
      void broker.dispatch(instanceId, AIRI_PLATFORM_MASTER_INSTANCE_ID, { type: 'membershipLeave' })
    }
  }

  defineInvokeHandler(context, electronPlatformRegister, async (_, options) => {
    const sender = ipcSender(options)
    const window = sender
      ? BrowserWindow.fromWebContents(sender)
      : null
    if (!sender || !window || window.isDestroyed())
      throw new Error('Only an app window can register a platform instance.')

    await startPromise
    const instanceId = rendererPlatformInstanceId(sender.id)
    releaseRenderer(instanceId, false)

    const { context: windowContext, dispose: disposeContext } = createContext(ipcMain, window, { onlySameWindow: true })
    const incoming = defineInvoke(windowContext, electronPlatformIncoming)
    const detach = broker.attach(instanceId, async (fromInstanceId, request) => {
      return await incoming({ fromInstanceId, request })
    })
    const onDestroyed = () => releaseRenderer(instanceId, true)
    sender.once('destroyed', onDestroyed)
    registrations.set(instanceId, {
      dispose() {
        detach()
        disposeContext()
        sender.removeListener('destroyed', onDestroyed)
      },
    })

    return {
      instanceId,
      masterInstanceId: AIRI_PLATFORM_MASTER_INSTANCE_ID,
    }
  })

  defineInvokeHandler(context, electronPlatformWireRequest, async (payload, options) => {
    const sender = ipcSender(options)
    if (!sender)
      return { outcome: 'unavailable', reason: 'The platform wire request has no sending window.' }
    const fromInstanceId = rendererPlatformInstanceId(sender.id)
    if (!registrations.has(fromInstanceId))
      return { outcome: 'unavailable', reason: 'The sending window has not registered a platform instance.' }
    return await broker.dispatch(fromInstanceId, payload.targetInstanceId, payload.request)
  })

  defineInvokeHandler(context, electronPlatformListPeers, async (_, options) => {
    const sender = ipcSender(options)
    if (!sender || !registrations.has(rendererPlatformInstanceId(sender.id)))
      return []
    return broker.listPeerIds(rendererPlatformInstanceId(sender.id))
  })

  startPromise = instance.start()
  try {
    await startPromise
  }
  catch (error) {
    // A failed platform must not blank every window. Its snapshot and enumeration remain
    // observable from devtools so the failure can be diagnosed instead of hidden.
    console.error('[@proj-airi/stage-tamagotchi] [platform] master failed to start:', error)
  }

  onAppBeforeQuit(async () => {
    const instanceIds = Array.from(registrations.keys())
    for (const instanceId of instanceIds)
      releaseRenderer(instanceId, false)
    await startPromise.catch(() => {})
    await instance.stop().catch((error) => {
      console.warn('[@proj-airi/stage-tamagotchi] [platform] master did not stop cleanly:', error)
    })
  })

  return instance
}
