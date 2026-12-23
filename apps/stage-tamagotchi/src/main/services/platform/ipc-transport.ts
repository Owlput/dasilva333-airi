import type { PlatformTransport, PlatformWireReply, PlatformWireRequest } from '@proj-airi/platform'

import { errorMessageFrom } from '@moeru/std'

type PlatformEndpointHandler = (fromInstanceId: string, request: PlatformWireRequest) => Promise<PlatformWireReply>

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? (String(error))
}

/**
 * Routes RFC 0011 wire requests between the main master and registered renderer scopes.
 * A caller id is supplied by the receiving Eventa boundary (the sending webContents), never
 * by the request payload; this broker is the single place where that mapping is applied.
 */
export function createPlatformIpcBroker() {
  const endpoints = new Map<string, PlatformEndpointHandler>()

  function attach(instanceId: string, handler: PlatformEndpointHandler): () => void {
    endpoints.set(instanceId, handler)
    return () => {
      if (endpoints.get(instanceId) === handler)
        endpoints.delete(instanceId)
    }
  }

  async function dispatch(fromInstanceId: string, targetInstanceId: string, request: PlatformWireRequest): Promise<PlatformWireReply> {
    const target = endpoints.get(targetInstanceId)
    if (!target)
      return { outcome: 'unavailable', reason: `Platform instance "${targetInstanceId}" is not reachable.` }

    try {
      return await target(fromInstanceId, request)
    }
    catch (error) {
      // The boundary could not establish delivery. This is not proof that the target did
      // not accept the message, so it must stay "unknown", never an empty success.
      return {
        outcome: 'unknown',
        reason: errorMessage(error),
      }
    }
  }

  function listPeerIds(forInstanceId: string): string[] {
    return [
      ...endpoints.keys(),
    ].filter(instanceId => instanceId !== forInstanceId)
  }

  function has(instanceId: string): boolean {
    return endpoints.has(instanceId)
  }

  return {
    attach,
    dispatch,
    listPeerIds,
    has,
  }
}

export type PlatformIpcBroker = ReturnType<typeof createPlatformIpcBroker>

export function createPlatformIpcBrokerTransport(broker: PlatformIpcBroker, instanceId: string): PlatformTransport {
  let detachListener: (() => void) | null = null

  return {
    async listen(handler) {
      detachListener?.()
      detachListener = broker.attach(instanceId, handler)
      return {
        close: async () => {
          detachListener?.()
          detachListener = null
        },
      }
    },
    request(targetInstanceId, request) {
      return broker.dispatch(instanceId, targetInstanceId, request)
    },
    listPeerIds() {
      return broker.listPeerIds(instanceId)
    },
  }
}
