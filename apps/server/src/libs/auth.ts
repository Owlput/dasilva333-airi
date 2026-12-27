import type { Database } from './db'
import type { Env } from './env'

import { PLATFORM_ACCESS_AUDIENCE, PLATFORM_ACCESS_SCOPE } from '@proj-airi/server-shared/types'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer, deviceAuthorization, jwt } from 'better-auth/plugins'

import * as authSchema from '../schemas/accounts'

export function createAuth(db: Database, env: Env) {
  const platformId = 'ai.moeru.airi'

  return betterAuth({
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        ...authSchema,
      },
    }),

    plugins: [
      bearer(),
      jwt({
        jwt: {
          issuer: env.API_SERVER_URL,
          audience: PLATFORM_ACCESS_AUDIENCE,
          expirationTime: '15m',
          definePayload: () => ({
            platformId,
            scope: PLATFORM_ACCESS_SCOPE,
          }),
        },
      }),
      deviceAuthorization(),
    ],

    emailAndPassword: {
      enabled: true,
    },

    baseURL: env.API_SERVER_URL,
    trustedOrigins: ['*'],

    // To skip state-mismatch errors
    // https://github.com/better-auth/better-auth/issues/4969#issuecomment-3397804378
    advanced: {
      defaultCookieAttributes: {
        sameSite: 'None', // this enables cross-site cookies
        secure: true, // required for SameSite=None
      },
    },

    socialProviders: {
      google: {
        clientId: env.AUTH_GOOGLE_CLIENT_ID,
        clientSecret: env.AUTH_GOOGLE_CLIENT_SECRET,
        scope: [
          'openid',
          'profile',
          'email',
          'https://www.googleapis.com/auth/drive.appdata',
        ],
      },
      github: {
        clientId: env.AUTH_GITHUB_CLIENT_ID,
        clientSecret: env.AUTH_GITHUB_CLIENT_SECRET,
      },
    },
  })
}
