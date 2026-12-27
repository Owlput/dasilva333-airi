import type { JWTVerifyGetKey } from 'jose'

import { PLATFORM_ACCESS_AUDIENCE, PLATFORM_ACCESS_SCOPE } from '@proj-airi/server-shared/types'
import { createRemoteJWKSet, errors, jwtVerify } from 'jose'

export interface PlatformAccessPrincipal {
  readonly issuer: string
  readonly userId: string
  readonly platformId: string
  readonly scopes: readonly string[]
}

export type PlatformTokenFailureCode
  = | 'malformed'
    | 'expired'
    | 'invalid'
    | 'wrong-audience'
    | 'wrong-issuer'
    | 'wrong-platform'
    | 'wrong-scope'

export type PlatformTokenVerificationResult
  = | { readonly ok: true, readonly principal: PlatformAccessPrincipal }
    | { readonly ok: false, readonly code: PlatformTokenFailureCode }

export interface PlatformTokenVerifierOptions {
  readonly issuer: string
  readonly platformId: string
  readonly keys: JWTVerifyGetKey
  readonly audience?: string
  readonly clockToleranceSeconds?: number
  readonly now?: () => number
}

export interface RemotePlatformTokenVerifierOptions extends Omit<PlatformTokenVerifierOptions, 'keys'> {
  readonly jwksUrl: string | URL
}

const MAX_TOKEN_LENGTH = 16_384

function scopesOf(value: unknown): readonly string[] {
  if (typeof value === 'string')
    return value.split(/\s+/).filter(Boolean)
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === 'string')
  return []
}

/**
 * The single platform-token verification path used by every runtime host.
 * The issuer is Better Auth's JWT plugin; hosts only supply its public keys,
 * issuer, and expected platform id.
 */
export function createPlatformTokenVerifier(options: PlatformTokenVerifierOptions): (token: string) => Promise<PlatformTokenVerificationResult> {
  const audience = options.audience ?? PLATFORM_ACCESS_AUDIENCE

  return async (token) => {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH)
      return { ok: false, code: 'malformed' }

    try {
      const verified = await jwtVerify(token, options.keys, {
        issuer: options.issuer,
        audience,
        clockTolerance: options.clockToleranceSeconds ?? 5,
        ...(options.now ? { currentDate: new Date(options.now()) } : {}),
      })
      const { payload } = verified

      if (typeof payload.sub !== 'string' || payload.sub.length === 0)
        return { ok: false, code: 'invalid' }
      if (payload.platformId !== options.platformId)
        return { ok: false, code: 'wrong-platform' }

      const scopes = scopesOf(payload.scope)
      if (!scopes.includes(PLATFORM_ACCESS_SCOPE))
        return { ok: false, code: 'wrong-scope' }

      return {
        ok: true,
        principal: {
          issuer: options.issuer,
          userId: payload.sub,
          platformId: options.platformId,
          scopes,
        },
      }
    }
    catch (error) {
      if (error instanceof errors.JWTInvalid || error instanceof errors.JWSInvalid)
        return { ok: false, code: 'malformed' }
      if (error instanceof errors.JWTExpired)
        return { ok: false, code: 'expired' }
      if (error instanceof errors.JWTClaimValidationFailed) {
        if (error.claim === 'iss')
          return { ok: false, code: 'wrong-issuer' }
        if (error.claim === 'aud')
          return { ok: false, code: 'wrong-audience' }
      }
      return { ok: false, code: 'invalid' }
    }
  }
}

/**
 * Verify with the issuer's cached JWKS. Hosts that can fetch the Better Auth
 * issuer use this directly; tests and offline verifiers can pass local keys to
 * createPlatformTokenVerifier instead.
 */
export function createRemotePlatformTokenVerifier(options: RemotePlatformTokenVerifierOptions): (token: string) => Promise<PlatformTokenVerificationResult> {
  return createPlatformTokenVerifier({
    ...options,
    keys: createRemoteJWKSet(options.jwksUrl instanceof URL ? options.jwksUrl : new URL(options.jwksUrl)),
  })
}
