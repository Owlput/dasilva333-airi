import type { PlatformTransport, PlatformTransportListener, PlatformWireHandler, PlatformWireReply, PlatformWireRequest } from './transport'

import { errorMessageFrom } from '@moeru/std'

interface InMemoryEndpoint {
  reachable: boolean
  handler: PlatformWireHandler | null
}

export interface InMemoryPlatformNetwork {
  /** Bind one endpoint to one platform instance id. */
  bind: (instanceId: string) => PlatformTransport
  /**
   * Test control for an unreachable boundary. This does not change platform
   * state, withdraw a grant or establish that the platform instance is lost.
   */
  setReachable: (instanceId: string, reachable: boolean) => void
}

function unavailable(reason: string): PlatformWireReply {
  return { outcome: 'unavailable', reason }
}

/**
 * Contract-test transport. It moves cloned values between endpoints, but the
 * endpoints still live in one JavaScript realm; this is not a memory boundary.
 */
export function createInMemoryPlatformNetwork(): InMemoryPlatformNetwork {
  const endpoints = new Map<string, InMemoryEndpoint>()

  function endpointFor(instanceId: string): InMemoryEndpoint {
    const endpoint = endpoints.get(instanceId)
    if (!endpoint)
      throw new Error(`No in-memory platform endpoint is bound to "${instanceId}".`)
    return endpoint
  }

  return {
    bind(instanceId: string) {
      if (endpoints.has(instanceId))
        throw new Error(`An in-memory platform endpoint is already bound to "${instanceId}".`)

      const local: InMemoryEndpoint = { reachable: true, handler: null }
      endpoints.set(instanceId, local)

      return {
        async listen(handler) {
          if (local.handler)
            throw new Error(`The in-memory platform endpoint "${instanceId}" is already listening.`)

          local.handler = handler
          let closed = false
          const listener: PlatformTransportListener = {
            async close() {
              if (closed)
                return
              closed = true
              if (local.handler === handler)
                local.handler = null
            },
          }
          return listener
        },

        async request(targetInstanceId, request) {
          if (!local.reachable)
            return unavailable(`The caller endpoint "${instanceId}" is unreachable.`)

          const target = endpoints.get(targetInstanceId)
          if (!target || !target.handler || !target.reachable)
            return unavailable(`No reachable platform endpoint "${targetInstanceId}" is listening.`)

          try {
            const transferredRequest = structuredClone(request) as PlatformWireRequest
            const reply = await target.handler(instanceId, transferredRequest)
            return structuredClone(reply) as PlatformWireReply
          }
          catch (error) {
            return {
              outcome: 'unknown',
              reason: errorMessageFrom(error) ?? ('The in-memory transport could not complete the transfer.'),
            }
          }
        },

        listPeerIds() {
          return [
            ...endpoints.keys(),
          ]
        },
      } satisfies PlatformTransport
    },

    setReachable(instanceId, reachable) {
      endpointFor(instanceId).reachable = reachable
    },
  }
}
