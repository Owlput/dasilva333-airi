import type { HonoEnv } from './types/hono'

import process from 'node:process'

import { initLogger, LoggerFormat, LoggerLevel, useLogger } from '@guiiai/logg'
import { serve } from '@hono/node-server'
import { createPlatformRelayServer, createRemotePlatformTokenVerifier } from '@proj-airi/server-runtime/platform'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { logger as honoLogger } from 'hono/logger'
import { createLoggLogger, injeca } from 'injeca'
import { WebSocketServer } from 'ws'

import { createAuth } from './libs/auth'
import { createDrizzle, migrateDatabase } from './libs/db'
import { parsedEnv } from './libs/env'
import { initOtel } from './libs/otel'
import { sessionMiddleware } from './middlewares/auth'
import { otelMiddleware } from './middlewares/otel'
import { createCharacterRoutes } from './routes/characters'
import { createChatRoutes } from './routes/chats'
import { createGoogleDriveRoutes } from './routes/gdrive'
import { createPlatformWebSocketRoute } from './routes/platform'
import { createPluginRoutes } from './routes/plugins'
import { createProviderRoutes } from './routes/providers'
import { createCharacterService } from './services/characters'
import { createChatService } from './services/chats'
import { createGoogleDriveService } from './services/gdrive'
import { createPluginService } from './services/plugins'
import { createProviderService } from './services/providers'
import { ApiError, createInternalError } from './utils/error'
import { getTrustedOrigin } from './utils/origin'

type AuthService = ReturnType<typeof createAuth>
type CharacterService = ReturnType<typeof createCharacterService>
type ChatService = ReturnType<typeof createChatService>
type ProviderService = ReturnType<typeof createProviderService>
type GoogleDriveService = ReturnType<typeof createGoogleDriveService>
type PluginService = ReturnType<typeof createPluginService>

type OtelMetrics = ReturnType<typeof initOtel>

interface AppDeps {
  auth: AuthService
  characterService: CharacterService
  chatService: ChatService
  providerService: ProviderService
  gdriveService: GoogleDriveService
  pluginService: PluginService
  otel: OtelMetrics | null
  platformRelay: ReturnType<typeof createPlatformRelayServer>
}

function buildApp({ auth, characterService, chatService, providerService, gdriveService, pluginService, otel, platformRelay }: AppDeps) {
  const logger = useLogger('app').useGlobalConfig()

  const app = new Hono<HonoEnv>()
    .use(
      '/api/*',
      cors({
        origin: origin => getTrustedOrigin(origin),
        credentials: true,
      }),
    )
    .use(honoLogger())

  if (otel) {
    app.use('*', otelMiddleware(otel))
  }

  return app
    .use('*', sessionMiddleware(auth))
    .use('*', bodyLimit({ maxSize: 1024 * 1024 }))
    .onError((err, c) => {
      if (err instanceof ApiError) {
        logger.withError(err).warn('API error occurred')

        return c.json({
          error: err.errorCode,
          message: err.message,
          details: err.details,
        }, err.statusCode)
      }

      logger.withError(err).error('Unhandled error')
      const internalError = createInternalError()
      return c.json({
        error: internalError.errorCode,
        message: internalError.message,
      }, internalError.statusCode)
    })

    /**
     * Health check route.
     */
    .on('GET', '/health', c => c.json({ status: 'ok' }))

    /**
     * Auth routes are handled by the auth instance directly,
     * Powered by better-auth.
     */
    .on(['POST', 'GET'], '/api/auth/*', c => auth.handler(c.req.raw))

    /**
     * Character routes are handled by the character service.
     */
    .route('/api/characters', createCharacterRoutes(characterService))

    /**
     * Provider routes are handled by the provider service.
     */
    .route('/api/providers', createProviderRoutes(providerService))

    /**
     * Chat routes are handled by the chat service.
     */
    .route('/api/chats', createChatRoutes(chatService))

    /**
     * Google Drive AppData routes.
     */
    .route('/api/gdrive', createGoogleDriveRoutes(gdriveService))

    /**
     * Static plugin tree for the web lane's disk plugins (handover P5).
     */
    .route('/api/plugins', createPluginRoutes(pluginService))

    /**
     * Authenticated platform relay. The dedicated server routes frames and owns
     * socket presence; the desktop master owns platform membership.
     */
    .get('/api/platform/ws', createPlatformWebSocketRoute(platformRelay))
}

export type AppType = ReturnType<typeof buildApp>

async function createApp() {
  initLogger(LoggerLevel.Debug, LoggerFormat.Pretty)
  injeca.setLogger(createLoggLogger(useLogger('injeca').useGlobalConfig()))
  const logger = useLogger('app').useGlobalConfig()

  const otel = injeca.provide('otel', {
    dependsOn: { env: parsedEnv },
    // NOTICE: injeca 0.5 dropped the global `lifecycle` object; per-unit `on('stop')`
    // hooks (fired by injeca.stop() at shutdown) replace the old appHooks.onStop.
    build: ({ dependsOn, on }) => {
      const o = initOtel(dependsOn.env)
      if (!o)
        return null

      on('stop', () => o.shutdown())
      return o
    },
  })

  const db = injeca.provide('services:db', {
    build: async ({ on }) => {
      const { db: dbInstance, pool } = createDrizzle()
      await dbInstance.execute('SELECT 1')
      logger.log('Connected to database')
      await migrateDatabase(dbInstance)
      logger.log('Applied schema')

      on('stop', () => pool.end())
      return dbInstance
    },
  })

  const auth = injeca.provide('services:auth', {
    dependsOn: { db, env: parsedEnv },
    build: ({ dependsOn }) => createAuth(dependsOn.db, dependsOn.env),
  })

  const characterService = injeca.provide('services:characters', {
    dependsOn: { db },
    build: ({ dependsOn }) => createCharacterService(dependsOn.db),
  })

  const providerService = injeca.provide('services:providers', {
    dependsOn: { db },
    build: ({ dependsOn }) => createProviderService(dependsOn.db),
  })

  const chatService = injeca.provide('services:chats', {
    dependsOn: { db },
    build: ({ dependsOn }) => createChatService(dependsOn.db),
  })

  const gdriveService = injeca.provide('services:gdrive', {
    dependsOn: { db, env: parsedEnv },
    build: ({ dependsOn }) => createGoogleDriveService(dependsOn.db, dependsOn.env),
  })

  const pluginService = injeca.provide('services:plugins', {
    dependsOn: { env: parsedEnv },
    build: ({ dependsOn }) => createPluginService(dependsOn.env.PLUGINS_ROOT),
  })

  const platformRelay = injeca.provide('services:platform-relay', {
    dependsOn: { env: parsedEnv },
    build: ({ dependsOn, on }) => {
      const relay = createPlatformRelayServer({
        verifyToken: createRemotePlatformTokenVerifier({
          issuer: dependsOn.env.API_SERVER_URL,
          jwksUrl: new URL('/api/auth/jwks', dependsOn.env.API_SERVER_URL),
          platformId: 'ai.moeru.airi',
        }),
      })
      on('stop', () => relay.close())
      return relay
    },
  })

  await injeca.start()
  const resolved = await injeca.resolve({
    auth,
    characterService,
    chatService,
    providerService,
    gdriveService,
    pluginService,
    otel,
    platformRelay,
  })
  const app = buildApp({
    auth: resolved.auth,
    characterService: resolved.characterService,
    chatService: resolved.chatService,
    providerService: resolved.providerService,
    gdriveService: resolved.gdriveService,
    pluginService: resolved.pluginService,
    otel: resolved.otel,
    platformRelay: resolved.platformRelay,
  })

  logger.withFields({ port: 3000 }).log('Server started')

  return app
}

const websocketServer = new WebSocketServer({ noServer: true })

// eslint-disable-next-line antfu/no-top-level-await
const app = await createApp()

serve({
  fetch: app.fetch,
  websocket: { server: websocketServer },
})

function handleError(error: unknown, type: string) {
  useLogger().withError(error).error(type)
}

process.on('uncaughtException', error => handleError(error, 'Uncaught exception'))
process.on('unhandledRejection', error => handleError(error, 'Unhandled rejection'))
