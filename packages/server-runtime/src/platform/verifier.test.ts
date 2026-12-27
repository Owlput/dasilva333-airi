import type { AddressInfo } from 'node:net'

import { createServer } from 'node:http'

import { PLATFORM_ACCESS_AUDIENCE, PLATFORM_ACCESS_SCOPE } from '@proj-airi/server-shared/types'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { createPlatformTokenVerifier, createRemotePlatformTokenVerifier } from './verifier'

const issuer = 'https://auth.example.test'
const platformId = 'ai.moeru.airi'
const nowMs = 1_800_000_000_000
const nowSeconds = Math.floor(nowMs / 1000)

let privateKey: CryptoKey
let publicKey: CryptoKey
let verify: ReturnType<typeof createPlatformTokenVerifier>

beforeAll(async () => {
  const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  privateKey = pair.privateKey
  publicKey = pair.publicKey
  const publicJwk = await exportJWK(publicKey)
  verify = createPlatformTokenVerifier({
    issuer,
    platformId,
    keys: createLocalJWKSet({ keys: [{ ...publicJwk, kid: 'test-key', alg: 'EdDSA' }] }),
    now: () => nowMs,
  })
})

interface TokenClaims {
  readonly issuer?: string
  readonly audience?: string
  readonly subject?: string
  readonly platformId?: string
  readonly scope?: string
  readonly expiration?: number
}

async function signToken(overrides: TokenClaims = {}): Promise<string> {
  return await new SignJWT({
    platformId: overrides.platformId ?? platformId,
    scope: overrides.scope ?? PLATFORM_ACCESS_SCOPE,
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key' })
    .setIssuer(overrides.issuer ?? issuer)
    .setAudience(overrides.audience ?? PLATFORM_ACCESS_AUDIENCE)
    .setSubject(overrides.subject ?? 'user-1')
    .setIssuedAt(nowSeconds)
    .setExpirationTime(overrides.expiration ?? nowSeconds + 900)
    .sign(privateKey)
}

describe('platform token verifier', () => {
  it('accepts a valid platform token and returns the authenticated scope', async () => {
    await expect(verify(await signToken())).resolves.toEqual({
      ok: true,
      principal: {
        issuer,
        userId: 'user-1',
        platformId,
        scopes: [PLATFORM_ACCESS_SCOPE],
      },
    })
  })

  it('rejects expired, malformed, and wrongly signed tokens', async () => {
    await expect(verify(await signToken({ expiration: nowSeconds - 10 }))).resolves.toEqual({ ok: false, code: 'expired' })
    await expect(verify('not-a-jwt')).resolves.toEqual({ ok: false, code: 'malformed' })

    const valid = await signToken()
    const tampered = `${valid.slice(0, -1)}${valid.endsWith('a') ? 'b' : 'a'}`
    await expect(verify(tampered)).resolves.toEqual({ ok: false, code: 'invalid' })
  })

  it('rejects tokens for another issuer or audience', async () => {
    await expect(verify(await signToken({ issuer: 'https://other.example.test' }))).resolves.toEqual({ ok: false, code: 'wrong-issuer' })
    await expect(verify(await signToken({ audience: 'other-audience' }))).resolves.toEqual({ ok: false, code: 'wrong-audience' })
  })

  it('rejects tokens for another platform or without the platform scope', async () => {
    await expect(verify(await signToken({ platformId: 'another-platform' }))).resolves.toEqual({ ok: false, code: 'wrong-platform' })
    await expect(verify(await signToken({ scope: 'something.else' }))).resolves.toEqual({ ok: false, code: 'wrong-scope' })
    await expect(verify(await signToken({ subject: '' }))).resolves.toEqual({ ok: false, code: 'invalid' })
  })

  it('verifies through a remote JWKS endpoint', async () => {
    const jwk = await exportJWK(publicKey)
    const server = createServer((_, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ keys: [{ ...jwk, kid: 'test-key', alg: 'EdDSA' }] }))
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    try {
      const { port } = server.address() as AddressInfo
      const remoteVerify = createRemotePlatformTokenVerifier({
        issuer,
        platformId,
        jwksUrl: `http://127.0.0.1:${port}/api/auth/jwks`,
        now: () => nowMs,
      })
      await expect(remoteVerify(await signToken())).resolves.toMatchObject({
        ok: true,
        principal: { userId: 'user-1', platformId },
      })
    }
    finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    }
  })
})
