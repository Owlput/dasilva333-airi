import type { JSONWebKeySet } from 'jose'

import type { Env } from './env'

import { createPlatformTokenVerifier } from '@proj-airi/server-runtime/platform'
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createAuth } from './auth'
import { createDrizzle, migrateDatabase } from './db'

const baseUrl = 'https://auth.example.test'
const env: Env = {
  API_SERVER_URL: baseUrl,
  AUTH_GOOGLE_CLIENT_ID: 'test-google-client',
  AUTH_GOOGLE_CLIENT_SECRET: 'test-google-secret',
  AUTH_GITHUB_CLIENT_ID: 'test-github-client',
  AUTH_GITHUB_CLIENT_SECRET: 'test-github-secret',
  OTEL_SERVICE_NAMESPACE: 'airi',
  OTEL_SERVICE_NAME: 'server',
  OTEL_TRACES_SAMPLING_RATIO: '1.0',
}
const email = 'platform-token-test@example.test'
const password = 'correct-horse-battery'

describe('unified Better Auth platform tokens', () => {
  let auth: ReturnType<typeof createAuth>
  let closeDatabase: () => Promise<void>
  let cookie: string
  let userId: string

  beforeAll(async () => {
    const { db, pool } = createDrizzle()
    closeDatabase = pool.end
    await migrateDatabase(db)
    auth = createAuth(db, env)

    const signup = await auth.handler(new Request(`${baseUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': baseUrl,
      },
      body: JSON.stringify({ name: 'Platform Test', email, password }),
    }))
    expect(signup.status).toBe(200)
    const body = await signup.json() as { user: { id: string } }
    userId = body.user.id
    cookie = signup.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    expect(cookie).toContain('better-auth')
  })

  afterAll(async () => {
    await closeDatabase()
  })

  it('exchanges an authenticated session for a signed, scoped platform JWT', async () => {
    const response = await auth.handler(new Request(`${baseUrl}/api/auth/token`, {
      headers: { cookie, origin: baseUrl },
    }))
    expect(response.status).toBe(200)
    const body = await response.json() as { token: string }
    expect(body.token.split('.')).toHaveLength(3)
    expect(decodeProtectedHeader(body.token).alg).toBe('EdDSA')
    expect(decodeJwt(body.token)).toMatchObject({
      sub: userId,
      iss: baseUrl,
      aud: 'airi-platform',
      platformId: 'ai.moeru.airi',
      scope: 'platform.connect',
    })

    const jwksResponse = await auth.handler(new Request(`${baseUrl}/api/auth/jwks`, {
      headers: { origin: baseUrl },
    }))
    expect(jwksResponse.status).toBe(200)
    const verify = createPlatformTokenVerifier({
      issuer: baseUrl,
      platformId: 'ai.moeru.airi',
      keys: createLocalJWKSet(await jwksResponse.json() as JSONWebKeySet),
    })
    await expect(verify(body.token)).resolves.toEqual({
      ok: true,
      principal: {
        issuer: baseUrl,
        userId,
        platformId: 'ai.moeru.airi',
        scopes: ['platform.connect'],
      },
    })
  })

  it('refuses to issue a platform JWT without an authenticated session', async () => {
    const response = await auth.handler(new Request(`${baseUrl}/api/auth/token`, {
      headers: { origin: baseUrl },
    }))
    expect(response.ok).toBe(false)
    expect(response.status).toBe(401)
  })

  it('lets a headless device obtain a session token through device authorization and exchange it for a JWT', async () => {
    const start = await auth.handler(new Request(`${baseUrl}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': baseUrl },
      body: JSON.stringify({ client_id: 'airi-headless-test', scope: 'platform.connect' }),
    }))
    expect(start.status).toBe(200)
    const code = await start.json() as { device_code: string, user_code: string, verification_uri: string }
    expect(code.device_code).toBeTruthy()
    expect(code.user_code).toBeTruthy()

    // The signed-in user claims the pending code, then approves it from their session.
    const pending = await auth.handler(new Request(`${baseUrl}/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, {
      headers: { cookie, origin: baseUrl },
    }))
    expect(pending.status).toBe(200)
    const approve = await auth.handler(new Request(`${baseUrl}/api/auth/device/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'origin': baseUrl },
      body: JSON.stringify({ userCode: code.user_code }),
    }))
    expect(approve.status).toBe(200)

    const exchange = await auth.handler(new Request(`${baseUrl}/api/auth/device/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': baseUrl },
      body: JSON.stringify({
        device_code: code.device_code,
        client_id: 'airi-headless-test',
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    }))
    const exchangeText = await exchange.clone().text()
    expect(exchange.status, exchangeText).toBe(200)
    const grant = await exchange.json() as { access_token: string, token_type: string }
    expect(grant.token_type).toBe('Bearer')

    const platformToken = await auth.handler(new Request(`${baseUrl}/api/auth/token`, {
      headers: { authorization: `Bearer ${grant.access_token}`, origin: baseUrl },
    }))
    expect(platformToken.status).toBe(200)
    const body = await platformToken.json() as { token: string }
    expect(decodeJwt(body.token)).toMatchObject({ sub: userId, aud: 'airi-platform' })
  })
})
