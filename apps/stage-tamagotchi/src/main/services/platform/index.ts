import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { PlatformFetch, PlatformInstance, PlatformWireReply } from '@proj-airi/platform'

import type { ElectronPlatformRegistration } from '../../../shared/eventa'

import process from 'node:process'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { createPlatformInstance, createPlatformTokenProvider, createWebSocketPlatformTransport, getPlatformWebSocketUrl, isValidPlatformInstanceId } from '@proj-airi/platform'
import { BrowserWindow, ipcMain, net } from 'electron'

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
  const shared = resolveSharedPlatformConfig()
  if (shared)
    return await setupSharedDesktopPlatform(context, shared)
  return await setupEventaDesktopPlatform(context)
}

interface SharedPlatformConfig {
  readonly serverUrl: string
  readonly masterInstanceId: string
}

function resolveSharedPlatformConfig(): SharedPlatformConfig | undefined {
  const serverUrl = process.env.AIRI_PLATFORM_SERVER_URL?.trim()
  const masterInstanceId = process.env.AIRI_PLATFORM_MASTER_INSTANCE_ID?.trim()
  if (!serverUrl && !masterInstanceId)
    return undefined
  if (!serverUrl || !masterInstanceId) {
    console.error('[platform] Shared mode requires both AIRI_PLATFORM_SERVER_URL and AIRI_PLATFORM_MASTER_INSTANCE_ID; using the local Eventa transport.')
    return undefined
  }
  try {
    getPlatformWebSocketUrl(serverUrl)
    if (!isValidPlatformInstanceId(masterInstanceId))
      throw new RangeError('AIRI_PLATFORM_MASTER_INSTANCE_ID is not a valid relay instance id.')
  }
  catch (error) {
    console.error('[platform] Shared mode configuration is invalid; using the local Eventa transport.', error)
    return undefined
  }
  return { serverUrl, masterInstanceId }
}

async function setupSharedDesktopPlatform(context: MainEventContext, shared: SharedPlatformConfig): Promise<PlatformInstance> {
  console.info(`[platform] Shared mode: desktop master "${shared.masterInstanceId}" -> ${shared.serverUrl}`)
  // net.fetch uses Electron's default session, which is also where the login UI stores its cookie.
  const electronFetch: PlatformFetch = (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init)
  const transport = createWebSocketPlatformTransport({
    url: getPlatformWebSocketUrl(shared.serverUrl),
    platformId: AIRI_PLATFORM_ID,
    instanceId: shared.masterInstanceId,
    getToken: createPlatformTokenProvider({
      serverUrl: shared.serverUrl,
      fetchImpl: electronFetch,
    }),
  })
  const instance = createPlatformInstance({
    platformId: AIRI_PLATFORM_ID,
    instanceId: shared.masterInstanceId,
    role: 'master',
    transport,
  })
  const startPromise = instance.start()

  defineInvokeHandler(context, electronPlatformRegister, async (_, options): Promise<ElectronPlatformRegistration> => {
    const sender = ipcSender(options)
    const window = sender
      ? BrowserWindow.fromWebContents(sender)
      : null
    if (!sender || !window || window.isDestroyed())
      throw new Error('Only an app window can register a platform instance.')
    await startPromise
    return {
      transport: 'websocket',
      instanceId: `renderer-${globalThis.crypto.randomUUID()}`,
      masterInstanceId: shared.masterInstanceId,
      serverUrl: shared.serverUrl,
    }
  })
  defineInvokeHandler(context, electronPlatformWireRequest, async (): Promise<PlatformWireReply> => ({
    outcome: 'unavailable',
    reason: 'The desktop platform is using the shared WebSocket transport.',
  }))
  defineInvokeHandler(context, electronPlatformListPeers, async () => [])

  try {
    await startPromise
  }
  catch (error) {
    console.error('[@proj-airi/stage-tamagotchi] [platform] shared master failed to start:', error)
  }

  onAppBeforeQuit(async () => {
    await startPromise.catch(() => {})
    await instance.stop().catch((error) => {
      console.warn('[@proj-airi/stage-tamagotchi] [platform] shared master did not stop cleanly:', error)
    })
  })

  return instance
}

async function setupEventaDesktopPlatform(context: MainEventContext): Promise<PlatformInstance> {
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
      transport: 'eventa',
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
