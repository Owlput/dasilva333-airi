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
import { createPlatformInstance } from '@proj-airi/platform'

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

/**
 * Every desktop renderer window is its own runtime scope. It registers with main, receives
 * main's master id from that boundary, and joins the one explicit master through Eventa.
 * The local instance has no SDK definitions yet; the platform layer itself is now live.
 */
let starting: Promise<PlatformInstance | null> | undefined

export interface RendererPlatformHostOptions {
  /** App-owned SDK definitions registered beside the renderer's inference SDK. */
  readonly sdks?: readonly SdkDefinition[]
}

export function startRendererPlatformHost(options: RendererPlatformHostOptions = {}): Promise<PlatformInstance | null> {
  return starting ??= startRendererPlatformHostOnce(options)
}

async function startRendererPlatformHostOnce(options: RendererPlatformHostOptions): Promise<PlatformInstance | null> {
  const context = getElectronEventaContext()
  if (!context)
    return null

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

  const register = defineInvoke(context, electronPlatformRegister)
  const requestWire = defineInvoke(context, electronPlatformWireRequest)
  const listPeers = defineInvoke(context, electronPlatformListPeers)
  const registration = await register()

  const instance = createPlatformInstance({
    platformId: AIRI_PLATFORM_ID,
    instanceId: registration.instanceId,
    role: 'slave',
    masterInstanceId: registration.masterInstanceId,
    sdks: [createInferenceSdkDefinition(), ...(options.sdks ?? [])],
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

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      void instance.stop().catch((error) => {
        console.warn('[platform] renderer instance did not stop cleanly:', error)
      })
    }, { once: true })
  }

  return instance
}
