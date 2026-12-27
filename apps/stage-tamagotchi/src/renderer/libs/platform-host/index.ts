import type {
  PlatformInstance,
  PlatformWireHandler,
  PlatformWireReply,
  PlatformWireRequest,
  SdkDefinition,
} from '@proj-airi/platform'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { getElectronEventaContext } from '@proj-airi/electron-vueuse'
import { createInferenceSdkDefinition } from '@proj-airi/inference-sdk/inference-api'
import { createPlatformInstance, createPlatformTokenProvider, startSharedPlatformPeer } from '@proj-airi/platform'

import {
  electronPlatformIncoming,
  electronPlatformListPeers,
  electronPlatformRegister,
  electronPlatformWireRequest,
} from '../../../shared/eventa'
import { AIRI_PLATFORM_ID } from '../../../shared/platform'

function wireFailure(error: unknown): PlatformWireReply {
  return {
    outcome: 'unknown',
    reason: errorMessageFrom(error) ?? (String(error)),
  }
}

interface RendererPlatformHostGlobal {
  __airiPlatform?: Promise<PlatformInstance | null>
}

const rendererGlobal = globalThis as typeof globalThis & RendererPlatformHostGlobal

/**
 * Every desktop renderer window is its own runtime scope. It registers with main, receives
 * main's master id from that boundary, and joins the one explicit master through Eventa.
 *
 * The instance is a renderer-process global: every module in this window resolves the
 * same promise. A page reload (including Vite's HMR reload path) drops this global and
 * starts a new platform instance; sessions held by the previous instance are lost.
 */

export interface RendererPlatformHostOptions {
  /** App-owned SDK definitions registered beside the renderer's inference SDK. */
  readonly sdks?: readonly SdkDefinition[]
}

export function startRendererPlatformHost(options: RendererPlatformHostOptions = {}): Promise<PlatformInstance | null> {
  return rendererGlobal.__airiPlatform ??= startRendererPlatformHostOnce(options)
}

/** The platform started by this renderer entry, exposed through its process global. */
export function getRendererPlatformHost(): Promise<PlatformInstance | null> | undefined {
  return rendererGlobal.__airiPlatform
}

async function startRendererPlatformHostOnce(options: RendererPlatformHostOptions): Promise<PlatformInstance | null> {
  const context = getElectronEventaContext()
  if (!context)
    return null

  const register = defineInvoke(context, electronPlatformRegister)
  const registration = await register()
  const sdks = [createInferenceSdkDefinition(), ...(options.sdks ?? [])]
  let instance: PlatformInstance

  if (registration.transport === 'websocket') {
    if (!registration.serverUrl)
      throw new Error('The shared desktop platform registration had no server URL.')
    const peer = await startSharedPlatformPeer({
      serverUrl: registration.serverUrl,
      platformId: AIRI_PLATFORM_ID,
      masterInstanceId: registration.masterInstanceId,
      instanceId: registration.instanceId,
      getToken: createPlatformTokenProvider({ serverUrl: registration.serverUrl }),
      sdks,
    })
    instance = peer.instance
  }
  else {
    let incomingHandler: PlatformWireHandler | null = null
    defineInvokeHandler(context, electronPlatformIncoming, async (payload): Promise<PlatformWireReply> => {
      if (!incomingHandler)
        return { outcome: 'unavailable', reason: 'The renderer platform transport is not listening.' }
      try {
        return await incomingHandler(payload.fromInstanceId, payload.request)
      }
      catch (error) {
        return wireFailure(error)
      }
    })
    const requestWire = defineInvoke(context, electronPlatformWireRequest)
    const listPeers = defineInvoke(context, electronPlatformListPeers)
    instance = createPlatformInstance({
      platformId: AIRI_PLATFORM_ID,
      instanceId: registration.instanceId,
      role: 'slave',
      masterInstanceId: registration.masterInstanceId,
      sdks,
      transport: {
        async listen(handler) {
          incomingHandler = handler
          return {
            close: async () => {
              if (incomingHandler === handler)
                incomingHandler = null
            },
          }
        },
        request(targetInstanceId, request: PlatformWireRequest) {
          return requestWire({ targetInstanceId, request })
        },
        listPeerIds() {
          return listPeers()
        },
      },
    })
    await instance.start()
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      void instance.stop().catch((error) => {
        console.warn('[platform] renderer instance did not stop cleanly:', error)
      })
    }, { once: true })
  }

  return instance
}
