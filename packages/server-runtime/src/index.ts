import type { MetadataEventSource, WebSocketEvent } from '@proj-airi/server-shared/types'

import type {
  RouteContext,
  RouteDecision,
  RouteMiddleware,
  RoutingPolicy,
} from './middlewares'
import type { AuthenticatedPeer, HubPeerConn, Peer } from './types'

import { availableLogLevelStrings, Format, LogLevelString, logLevelStringToLogLevelMap, useLogg } from '@guiiai/logg'
import { errorMessageFrom } from '@moeru/std'
import { MessageHeartbeat, MessageHeartbeatKind, WebSocketEventSource } from '@proj-airi/server-shared/types'
import { defineWebSocketHandler, H3 } from 'h3'
import { nanoid } from 'nanoid'
import { parse, stringify } from 'superjson'

import packageJSON from '../package.json'

import { optionOrEnv } from './config'
import {
  collectDestinations,
  createPolicyMiddleware,
  isDevtoolsPeer,
  matchesDestinations,
} from './middlewares'

function createServerEventMetadata(serverInstanceId: string, parentId?: string): { source: MetadataEventSource, event: { id: string, parentId?: string } } {
  return {
    event: {
      id: nanoid(),
      parentId,
    },
    source: {
      kind: 'plugin',
      plugin: {
        id: WebSocketEventSource.Server,
        version: packageJSON.version,
      },
      id: serverInstanceId,
    },
  }
}

// pre-stringified responses, make sure to use the `send` helper function to send them
const RESPONSES = {
  authenticated: (serverInstanceId: string, parentId?: string) => ({
    type: 'module:authenticated',
    data: { authenticated: true },
    metadata: createServerEventMetadata(serverInstanceId, parentId),
  }),
  notAuthenticated: (serverInstanceId: string, parentId?: string) => ({
    type: 'error',
    data: { message: 'not authenticated' },
    metadata: createServerEventMetadata(serverInstanceId, parentId),
  }),
  error: (message: string, serverInstanceId: string, parentId?: string) => ({
    type: 'error',
    data: { message },
    metadata: createServerEventMetadata(serverInstanceId, parentId),
  }),
  heartbeat: (kind: MessageHeartbeatKind, message: MessageHeartbeat | string, serverInstanceId: string, parentId?: string) => ({
    type: 'transport:connection:heartbeat',
    data: {
      kind,
      message,
      at: Date.now(),
    },
    metadata: createServerEventMetadata(serverInstanceId, parentId),
  }),
} satisfies Record<string, (...args: never[]) => WebSocketEvent<Record<string, unknown>>>

const DEFAULT_HEARTBEAT_TTL_MS = 60_000

// helper send function
function send(peer: Peer, event: WebSocketEvent<Record<string, unknown>> | string) {
  peer.send(typeof event === 'string'
    ? event
    : stringify(event))
}

/**
 * Channel-level facts handed to {@link AppOptions.auth.validate}. Deliberately
 * transport-free: an HTTP origin or a remote address is the adapter's business,
 * not the channel's.
 */
export interface AuthContext {
  peerId: string
  caller?: string
  purpose?: string
}

export interface AppOptions {
  instanceId?: string
  auth?: {
    /**
     * Shared token compared against the presented one. Optional when `validate`
     * is provided; when neither is set a random token is generated.
     */
    token?: string
    /**
     * Async token validator, taking precedence over `token`. Use this to accept
     * per-client tokens and to revoke them without restarting the server.
     */
    validate?: (token: string, context: AuthContext) => boolean | Promise<boolean>
  }
  /**
   * When set, browser connections must present an `Origin` header from this
   * list. Requests without an `Origin` header (non-browser clients) are allowed.
   * Undefined preserves the historical behaviour of accepting any origin.
   */
  allowedOrigins?: string[]
  logger?: {
    app?: { level?: LogLevelString, format?: Format }
    websocket?: { level?: LogLevelString, format?: Format }
  }
  routing?: {
    middleware?: RouteMiddleware[]
    allowBypass?: boolean
    policy?: RoutingPolicy
  }
  heartbeat?: {
    readTimeout?: number
    message?: MessageHeartbeat | string
  }
  /**
   * Per-connection observer seam for platform layers (e.g. the plugin bridge
   * hub): called for every inbound WebSocket. Deliberately transport-only —
   * the hub keeps owning authentication and relay, and nothing here changes
   * the behavior of existing peers.
   */
  connections?: {
    onOpen?: (conn: HubPeerConn) => void
  }
}

export type { RouteContext, RouteDecision, RouteMiddleware, RoutingPolicy } from './middlewares'
export type { Peer as HubPeer, HubPeerConn } from './types'

export function normalizeLoggerConfig(options?: AppOptions) {
  const appLogLevel = optionOrEnv(options?.logger?.app?.level, 'LOG_LEVEL', LogLevelString.Log, {
    validator: (value): value is LogLevelString => availableLogLevelStrings.includes(value as LogLevelString),
  })
  const appLogFormat = optionOrEnv(options?.logger?.app?.format, 'LOG_FORMAT', Format.Pretty, {
    validator: (value): value is Format => Object.values(Format).includes(value as Format),
  })
  const websocketLogLevel = options?.logger?.websocket?.level || appLogLevel || LogLevelString.Log
  const websocketLogFormat = options?.logger?.websocket?.format || appLogFormat || Format.Pretty

  return {
    appLogLevel,
    appLogFormat,
    websocketLogLevel,
    websocketLogFormat,
  }
}

export function setupApp(options?: AppOptions): { app: H3, closeAllPeers: () => void } {
  const instanceId = options?.instanceId || optionOrEnv(undefined, 'SERVER_INSTANCE_ID', nanoid())
  const tokenValidator = options?.auth?.validate
  let authToken = optionOrEnv(options?.auth?.token, 'AUTHENTICATION_TOKEN', '')
  // A validator supersedes the shared token: it decides for itself, and keeping
  // a generated token around would only be noise in the log.
  const isTokenGenerated = !tokenValidator && !authToken
  if (isTokenGenerated) {
    authToken = nanoid()
  }

  const { appLogLevel, appLogFormat, websocketLogLevel, websocketLogFormat } = normalizeLoggerConfig(options)

  const appLogger = useLogg('@proj-airi/server-runtime').withLogLevel(logLevelStringToLogLevelMap[appLogLevel]).withFormat(appLogFormat)
  const logger = useLogg('@proj-airi/server-runtime:websocket').withLogLevel(logLevelStringToLogLevelMap[websocketLogLevel]).withFormat(websocketLogFormat)

  const app = new H3({
    onError: error => appLogger.withError(error).error('an error occurred'),
  })

  if (isTokenGenerated) {
    appLogger.warn('No authentication token provided via options or AUTHENTICATION_TOKEN env.')
    appLogger.warn('A secure App Key (Auth Token) has been automatically generated for this session.')
    appLogger.log(`>>> APP KEY: ${authToken} <<<`)
    appLogger.warn('Please use this key in your client settings (e.g. Stage UI -> Settings -> Connection -> App Key) to connect.')
  }

  const peers = new Map<string, AuthenticatedPeer>()
  const peersByModule = new Map<string, Map<number | undefined, AuthenticatedPeer>>()
  const allowedOrigins = options?.allowedOrigins
  // Per-connection observer state (AppOptions.connections): the platform
  // seam. Dispatch-only — this never intercepts, mutates, or re-routes.
  interface ConnObs {
    listeners: Set<(event: WebSocketEvent) => void>
    authListeners: Set<() => void>
    closeListeners: Set<() => void>
  }
  const conns = new Map<string, ConnObs>()

  function notifyConn(connId: string, kind: 'message' | 'auth' | 'close', event?: WebSocketEvent): void {
    const obs = conns.get(connId)
    if (!obs) {
      return
    }
    try {
      if (kind === 'message') {
        for (const listener of [...obs.listeners]) {
          listener(event!)
        }
      }
      else if (kind === 'auth') {
        for (const listener of [...obs.authListeners]) {
          listener()
        }
      }
      else {
        for (const listener of [...obs.closeListeners]) {
          listener()
        }
        conns.delete(connId)
      }
    }
    catch {
      // An observer fault must never take the hub's own message loop down.
    }
  }
  const heartbeatTtlMs = options?.heartbeat?.readTimeout ?? DEFAULT_HEARTBEAT_TTL_MS
  const heartbeatMessage = options?.heartbeat?.message ?? MessageHeartbeat.Pong
  const routingMiddleware = [
    ...(options?.routing?.policy
      ? [
          createPolicyMiddleware(options.routing.policy),
        ]
      : []),
    ...(options?.routing?.middleware ?? []),
  ]

  const HEALTH_CHECK_MISSES_UNHEALTHY = 5
  const HEALTH_CHECK_MISSES_DEAD = HEALTH_CHECK_MISSES_UNHEALTHY * 2
  const healthCheckIntervalMs = Math.max(5_000, Math.floor(heartbeatTtlMs / HEALTH_CHECK_MISSES_UNHEALTHY))

  const healthCheckTimer = setInterval(() => {
    const now = Date.now()
    for (const [id, peerInfo] of peers.entries()) {
      if (!peerInfo.lastHeartbeatAt) {
        continue
      }

      const elapsed = now - peerInfo.lastHeartbeatAt

      if (elapsed > healthCheckIntervalMs) {
        peerInfo.missedHeartbeats = (peerInfo.missedHeartbeats ?? 0) + 1
      }
      else {
        peerInfo.missedHeartbeats = 0
      }

      if (peerInfo.missedHeartbeats >= HEALTH_CHECK_MISSES_DEAD) {
        // 10 consecutive misses — completely dead, drop the peer
        logger.withFields({ peer: id, peerName: peerInfo.name, missedHeartbeats: peerInfo.missedHeartbeats }).debug('heartbeat expired after max misses, dropping peer')
        try {
          peerInfo.peer.close?.()
        }
        catch (error) {
          logger.withFields({ peer: id, peerName: peerInfo.name }).withError(error as Error).debug('failed to close expired peer')
        }
        peers.delete(id)
        unregisterModulePeer(peerInfo, 'heartbeat expired')
      }
      else if (peerInfo.missedHeartbeats >= HEALTH_CHECK_MISSES_UNHEALTHY && peerInfo.healthy !== false && peerInfo.name && peerInfo.identity) {
        // 5 consecutive misses — mark unhealthy
        peerInfo.healthy = false
        logger.withFields({ peer: id, peerName: peerInfo.name, missedHeartbeats: peerInfo.missedHeartbeats }).debug('heartbeat late, marking unhealthy')
        broadcastToAuthenticated({
          type: 'registry:modules:health:unhealthy',
          data: {
            name: peerInfo.name,
            index: peerInfo.index,
            identity: peerInfo.identity,
            reason: 'heartbeat late',
          },
          metadata: createServerEventMetadata(instanceId),
        })
      }
    }
  }, healthCheckIntervalMs)

  function registerModulePeer(p: AuthenticatedPeer, name: string, index?: number) {
    if (!peersByModule.has(name)) {
      peersByModule.set(name, new Map())
    }

    const group = peersByModule.get(name)!
    if (group.has(index)) {
      // log instead of silent overwrite
      logger.withFields({ name, index }).debug('peer replaced for module')
    }

    p.healthy = true
    group.set(index, p)
    broadcastRegistrySync()
  }

  function unregisterModulePeer(p: AuthenticatedPeer, reason?: string) {
    if (!p.name)
      return

    const group = peersByModule.get(p.name)
    if (group) {
      group.delete(p.index)

      if (group.size === 0) {
        peersByModule.delete(p.name)
      }
    }

    // broadcast module:de-announced to all authenticated peers
    if (p.identity) {
      broadcastToAuthenticated({
        type: 'module:de-announced',
        data: {
          name: p.name,
          index: p.index,
          identity: p.identity,
          reason,
        },
        metadata: createServerEventMetadata(instanceId),
      })
    }

    broadcastRegistrySync()
  }

  function listKnownModules() {
    return Array.from(peers.values())
      .filter(peerInfo => peerInfo.name && peerInfo.identity)
      .map(peerInfo => ({
        name: peerInfo.name,
        index: peerInfo.index,
        identity: peerInfo.identity!,
      }))
  }

  function sendRegistrySync(peer: Peer, parentId?: string) {
    send(peer, {
      type: 'registry:modules:sync',
      data: {
        modules: listKnownModules(),
      },
      metadata: createServerEventMetadata(instanceId, parentId),
    })
  }

  function broadcastRegistrySync() {
    for (const p of peers.values()) {
      if (p.authenticated) {
        sendRegistrySync(p.peer)
      }
    }
  }

  function broadcastToAuthenticated(event: WebSocketEvent<Record<string, unknown>>) {
    for (const p of peers.values()) {
      if (p.authenticated) {
        send(p.peer, event)
      }
    }
  }

  function isOriginAllowed(origin: string | undefined): boolean {
    if (!allowedOrigins?.length)
      return true
    // Non-browser clients send no Origin; the allowlist only constrains browsers.
    if (!origin)
      return true
    return allowedOrigins.includes(origin)
  }

  app.get('/ws', defineWebSocketHandler({
    open: (peer) => {
      const origin = peer.request?.headers?.get('origin') ?? undefined
      if (!isOriginAllowed(origin)) {
        logger.withFields({ peer: peer.id, origin }).warn('rejected connection from a disallowed origin')
        try {
          peer.close?.()
        }
        catch (error) {
          logger.withFields({ peer: peer.id }).withError(error as Error).debug('failed to close rejected peer')
        }
        return
      }

      peers.set(peer.id, {
        peer,
        authenticated: false,
        name: '',
        origin,
        lastHeartbeatAt: Date.now(),
      })

      if (!authToken && !tokenValidator) {
        logger.warn('No AUTHENTICATION_TOKEN provided. Gateway will only accept empty tokens for authentication. This is INSECURE.')
      }

      const obs: ConnObs = {
        listeners: new Set(),
        authListeners: new Set(),
        closeListeners: new Set(),
      }
      conns.set(peer.id, obs)
      const conn: HubPeerConn = {
        id: peer.id,
        get name() {
          return peers.get(peer.id)?.name ?? ''
        },
        get identity() {
          return peers.get(peer.id)?.identity
        },
        get authenticated() {
          return peers.get(peer.id)?.authenticated ?? false
        },
        send: event => send(peer, event as WebSocketEvent<Record<string, unknown>>),
        close: () => {
          try {
            peer.close?.()
          }
          catch {
            // already gone
          }
        },
        onMessage: (listener) => {
          obs.listeners.add(listener)
          return () => obs.listeners.delete(listener)
        },
        onAuthenticated: (listener) => {
          obs.authListeners.add(listener)
          return () => obs.authListeners.delete(listener)
        },
        onClose: (listener) => {
          obs.closeListeners.add(listener)
          return () => obs.closeListeners.delete(listener)
        },
      }
      try {
        options?.connections?.onOpen?.(conn)
      }
      catch (error) {
        logger.withFields({ peer: peer.id }).withError(error as Error).warn('connection observer threw on open')
      }

      logger.withFields({ peer: peer.id, activePeers: peers.size }).debug('[TESTING] connected')
    },
    message: (peer, message) => {
      const authenticatedPeer = peers.get(peer.id)
      let event: WebSocketEvent

      try {
        // NOTICE: SDK clients send events using superjson.stringify, so we must use
        // superjson.parse here instead of message.json() (which uses JSON.parse).
        // Using JSON.parse on a superjson-encoded string returns the wrapper object
        // { json: {...}, meta: {...} } with type=undefined, which breaks all event routing.
        //
        // However, external clients may send plain JSON (not superjson-encoded).
        // superjson.parse on plain JSON returns undefined since there is no `json` wrapper key.
        // In that case, fall back to JSON.parse so external clients can interoperate.
        const text = message.text()
        const parsed = parse<WebSocketEvent>(text)
        const potentialEvent = (parsed && typeof parsed === 'object' && 'type' in parsed)
          ? parsed
          : JSON.parse(text)

        if (!potentialEvent || typeof potentialEvent !== 'object' || !('type' in potentialEvent)) {
          send(peer, RESPONSES.error('invalid event format', instanceId))
          return
        }

        event = potentialEvent as WebSocketEvent
      }
      catch (err) {
        const errorMessage = errorMessageFrom(err) ?? (String(err))
        send(peer, RESPONSES.error(`invalid JSON, error: ${errorMessage}`, instanceId))

        return
      }

      const logFields = {
        peer: peer.id,
        peerAuthenticated: authenticatedPeer?.authenticated,
        peerName: authenticatedPeer?.name,
        peerIndex: authenticatedPeer?.index,
        peerIdentity: authenticatedPeer?.identity,
        eventSource: event.metadata?.source,
      }

      if (event.type === 'transport:connection:heartbeat' || event.type === 'output:gen-ai:chat:complete') {
        logger.withFields(logFields).debug('received event', { type: event.type })
      }
      else {
        logger.withFields(logFields).debug('received event', { type: event.type })
      }

      if (authenticatedPeer) {
        authenticatedPeer.lastHeartbeatAt = Date.now()
        if (event.metadata?.source) {
          authenticatedPeer.identity = event.metadata.source
        }
      }

      if (!authenticatedPeer?.authenticated && event.type !== 'module:authenticate' && event.type !== 'transport:connection:heartbeat') {
        const error = RESPONSES.error('not authenticated', instanceId, event.metadata?.event.id)
        send(peer, error)

        return
      }

      // Observer dispatch: authenticated traffic only, so a platform layer
      // never sees raw auth attempts (tokens are not its business).
      if (authenticatedPeer?.authenticated) {
        notifyConn(peer.id, 'message', event)
      }

      switch (event.type) {
        case 'transport:connection:heartbeat': {
          const p = peers.get(peer.id)
          if (p) {
            p.lastHeartbeatAt = Date.now()
            p.missedHeartbeats = 0

            // recover from unhealthy → healthy
            if (p.healthy === false && p.name && p.identity) {
              p.healthy = true
              logger.withFields({ peer: peer.id, peerName: p.name }).debug('heartbeat recovered, marking healthy')
              broadcastToAuthenticated({
                type: 'registry:modules:health:healthy',
                data: { name: p.name, index: p.index, identity: p.identity },
                metadata: createServerEventMetadata(instanceId, event.metadata?.event.id),
              })
            }
          }

          if (event.data.kind === MessageHeartbeatKind.Ping) {
            send(peer, RESPONSES.heartbeat(MessageHeartbeatKind.Pong, heartbeatMessage, instanceId, event.metadata?.event.id))
          }

          return
        }

        case 'module:authenticate': {
          const { caller, purpose, token } = event.data as { caller?: string, purpose?: string, token?: string }
          const authenticatedPeer = peers.get(peer.id)
          const authContext: AuthContext = { peerId: peer.id, caller, purpose }

          // NOTICE: validation may be asynchronous (per-client tokens live in a
          // host registry), so the accept path runs after this handler returns.
          // SDK clients wait for `module:authenticated` before announcing, so
          // nothing order-sensitive follows this message in practice.
          void (async () => {
            let accepted = false
            try {
              accepted = tokenValidator
                ? await tokenValidator(token ?? '', authContext)
                : !authToken || token === authToken
            }
            catch (error) {
              logger.withFields({ peer: peer.id }).withError(error as Error).warn('token validator threw, rejecting')
            }

            if (!accepted) {
              logger.withFields({
                peer: peer.id,
                peerRemote: peer.remoteAddress,
                peerRequest: peer.request.url,
                caller,
                purpose,
                tokenPresented: Boolean(token),
              }).warn('authentication failed: invalid token')
              send(peer, RESPONSES.error('invalid token', instanceId, event.metadata?.event.id))
              try {
                peer.close?.()
              }
              catch (error) {
                logger.withFields({ peer: peer.id }).withError(error as Error).debug('failed to close peer after auth failure')
              }

              return
            }

            logger.withFields({
              peer: peer.id,
              peerRemote: peer.remoteAddress,
              caller,
              purpose,
            }).log('authenticated')

            send(peer, RESPONSES.authenticated(instanceId, event.metadata?.event.id))
            if (authenticatedPeer) {
              authenticatedPeer.authenticated = true
              authenticatedPeer.caller = caller
              authenticatedPeer.purpose = purpose
              // The session is established: platform observers may now bind
              // policy to this connection (e.g. the plugin bridge hand-off).
              notifyConn(peer.id, 'auth')
            }

            sendRegistrySync(peer, event.metadata?.event.id)
          })().catch((error) => {
            logger.withFields({ peer: peer.id }).withError(error as Error).error('failed to complete authentication')
          })

          return
        }

        case 'module:announce': {
          const p = peers.get(peer.id)
          if (!p) {
            return
          }

          unregisterModulePeer(p, 're-announcing')

          // verify
          const { name, index, identity } = event.data as { name: string, index?: number, identity?: MetadataEventSource }
          if (!name || typeof name !== 'string') {
            send(peer, RESPONSES.error('the field \'name\' must be a non-empty string for event \'module:announce\'', instanceId))

            return
          }
          if (typeof index !== 'undefined') {
            if (!Number.isInteger(index) || index < 0) {
              send(peer, RESPONSES.error('the field \'index\' must be a non-negative integer for event \'module:announce\'', instanceId))

              return
            }
          }
          if (!identity || identity.kind !== 'plugin' || !identity.plugin?.id) {
            send(peer, RESPONSES.error('module identity must include kind=plugin and a plugin id for event \'module:announce\'', instanceId))

            return
          }
          if (authToken && !p.authenticated) {
            send(peer, RESPONSES.error('must authenticate before announcing', instanceId))

            return
          }

          p.name = name
          p.index = index
          if (identity) {
            p.identity = identity
          }

          registerModulePeer(p, name, index)

          // broadcast module:announced to all authenticated peers
          for (const other of peers.values()) {
            if (other.authenticated) {
              send(other.peer, {
                type: 'module:announced',
                data: { name, index, identity },
                metadata: createServerEventMetadata(instanceId, event.metadata?.event.id),
              })
            }
          }

          return
        }

        case 'ui:configure': {
          const data = event.data as {
            moduleName?: string
            moduleIndex?: number
            identity?: MetadataEventSource
            config?: Record<string, unknown>
          }
          const moduleName = data.moduleName ?? data.identity?.plugin?.id ?? ''
          const moduleIndex = data.moduleIndex
          const config = data.config

          if (moduleName === '') {
            send(peer, RESPONSES.error('the field \'moduleName\' can\'t be empty for event \'ui:configure\'', instanceId))

            return
          }
          if (typeof moduleIndex !== 'undefined') {
            if (!Number.isInteger(moduleIndex) || moduleIndex < 0) {
              send(peer, RESPONSES.error('the field \'moduleIndex\' must be a non-negative integer for event \'ui:configure\'', instanceId))

              return
            }
          }

          const target = peersByModule.get(moduleName)?.get(moduleIndex)
          if (target) {
            send(target.peer, {
              type: 'module:configure',
              data: { config: config ?? {} },
              // NOTICE: this will forward the original event metadata as-is
              metadata: event.metadata,
            })
          }
          else {
            send(peer, RESPONSES.error('module not found, it hasn\'t announced itself or the name is incorrect', instanceId))
          }

          return
        }
      }

      // default case
      const p = peers.get(peer.id)
      if (!p?.authenticated) {
        logger.withFields({
          peer: peer.id,
          peerName: p?.name,
          peerRemote: peer.remoteAddress,
          peerRequest: peer.request.url,
        }).debug('not authenticated')
        send(peer, RESPONSES.notAuthenticated(instanceId, event.metadata?.event.id))

        return
      }

      const payload = stringify(event)
      const allowBypass = options?.routing?.allowBypass !== false
      const shouldBypass = Boolean(event.route?.bypass && allowBypass && isDevtoolsPeer(p))
      const destinations = shouldBypass
        ? undefined
        : collectDestinations(event)
      const routingContext: RouteContext = {
        event,
        fromPeer: p,
        peers,
        destinations,
      }

      let decision: RouteDecision | undefined
      for (const middleware of routingMiddleware) {
        const result = middleware(routingContext)
        if (result) {
          decision = result
          break
        }
      }

      if (decision?.type === 'drop') {
        logger.withFields({ peer: peer.id, peerName: p.name, event }).debug('routing dropped event')
        return
      }

      const targetIds = decision?.type === 'targets'
        ? decision.targetIds
        : undefined
      const shouldBroadcast = decision?.type === 'broadcast' || !targetIds

      /*
      if (event.type !== 'output:gen-ai:chat:complete') {
        logger.withFields({ peer: peer.id, peerName: p.name, event }).log('broadcasting event to peers')
      }
      else {
        logger.withFields({ peer: peer.id, peerName: p.name, event }).debug('broadcasting event to peers')
      }
      */

      for (const [id, other] of peers.entries()) {
        if (id === peer.id) {
          logger.withFields({ peer: peer.id, peerName: p.name, event }).debug('not sending event to self')
          continue
        }

        // SECURITY: an unauthenticated connection must never observe traffic.
        if (!other.authenticated) {
          continue
        }

        if (!shouldBroadcast && targetIds && !targetIds.has(id)) {
          continue
        }

        if (shouldBroadcast && destinations && destinations.length > 0 && !matchesDestinations(destinations, other)) {
          continue
        }

        try {
          logger.withFields({
            fromPeer: peer.id,
            fromPeerName: p.name,
            toPeer: other.peer.id,
            toPeerName: other.name,
            event,
          }).debug('sending event to peer')
          other.peer.send(payload)
        }
        catch (err) {
          logger.withFields({
            fromPeer: peer.id,
            fromPeerName: p.name,
            toPeer: other.peer.id,
            toPeerName: other.name,
            event,
          }).withError(err as Error).error('failed to send event to peer, removing peer')
          logger.withFields({ peer: peer.id, peerName: other.name }).debug('removing closed peer')
          peers.delete(id)

          unregisterModulePeer(other, 'send failed')
        }
      }
    },
    error: (peer, error) => {
      logger.withFields({ peer: peer.id }).withError(error).error('an error occurred')
    },
    close: (peer, details) => {
      const p = peers.get(peer.id)
      if (p)
        unregisterModulePeer(p, 'connection closed')

      // Dispatch before dropping the peer record so observers can still read
      // connection facts (name, identity) while unwinding.
      notifyConn(peer.id, 'close')
      conns.delete(peer.id)

      logger.withFields({
        peer: peer.id,
        peerRemote: peer.remoteAddress,
        details,
        activePeers: peers.size,
      }).debug('[TESTING] closed')
      peers.delete(peer.id)
    },
  }))

  function closeAllPeers() {
    // The sweep is created inside setupApp; without this, every restart leaves
    // an interval running against a dead peer map.
    clearInterval(healthCheckTimer)
    logger.withFields({ totalPeers: peers.size }).log('closing all peers')
    for (const peer of peers.values()) {
      logger.withFields({ peer: peer.peer.id, peerName: peer.name }).debug('closing peer')
      peer.peer.close?.()
    }
  }

  return {
    app,
    closeAllPeers,
  }
}
