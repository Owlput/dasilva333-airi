import type { PlatformTransport } from './transport'
import type { WebSocketPlatformTransportOptions } from './transport/websocket'
import type { InstanceEndOutcome, PlatformInstance, SdkDefinition } from './types'

import { createPlatformInstance } from './instance'
import { createPlatformRequestDeduplicator } from './transport/request-deduplicator'
import { createWebSocketPlatformTransport } from './transport/websocket'

export const DEFAULT_PLATFORM_ID = 'ai.moeru.airi'
export const PLATFORM_ACCESS_PATH = '/api/auth/token'
export const PLATFORM_WEBSOCKET_PATH = '/api/platform/ws'
export const PLATFORM_DEVICE_CODE_PATH = '/api/auth/device/code'
export const PLATFORM_DEVICE_TOKEN_PATH = '/api/auth/device/token'
export const PLATFORM_DEVICE_VERIFY_PATH = '/api/auth/device'
export const PLATFORM_DEVICE_APPROVE_PATH = '/api/auth/device/approve'
export const PLATFORM_DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'

const PLATFORM_ID_PATTERN = /^[A-Z0-9][\w.:@-]{0,127}$/i

export type PlatformFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export function isValidPlatformInstanceId(value: string): boolean {
  return PLATFORM_ID_PATTERN.test(value)
}

export function assertPlatformInstanceId(value: string, label = 'Platform instance id'): void {
  if (!isValidPlatformInstanceId(value))
    throw new RangeError(`${label} must be 1-128 characters of letters, digits, punctuation ".", ":", "@", or "-".`)
}

function serverBaseUrl(serverUrl: string | URL): URL {
  const base = new URL(serverUrl.toString())
  if (base.protocol !== 'http:' && base.protocol !== 'https:')
    throw new TypeError('The platform server URL must use http or https.')
  base.search = ''
  base.hash = ''
  return base
}

function serverPath(serverUrl: string | URL, path: string): URL {
  const url = serverBaseUrl(serverUrl)
  const basePath = url.pathname.replace(/\/+$/, '')
  url.pathname = `${basePath}${path}`
  return url
}

export function getPlatformAccessTokenUrl(serverUrl: string | URL): string {
  return serverPath(serverUrl, PLATFORM_ACCESS_PATH).toString()
}

export function getPlatformWebSocketUrl(serverUrl: string | URL): string {
  const url = serverPath(serverUrl, PLATFORM_WEBSOCKET_PATH)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export interface PlatformTokenRequestOptions {
  readonly serverUrl: string | URL
  /** A Better Auth session bearer token instead of the ambient browser cookie. */
  readonly sessionToken?: string
  readonly fetchImpl?: PlatformFetch
  readonly signal?: AbortSignal
}

export async function fetchPlatformAccessToken(options: PlatformTokenRequestOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const headers = new Headers({ accept: 'application/json' })
  if (options.sessionToken)
    headers.set('authorization', `Bearer ${options.sessionToken}`)
  const response = await fetchImpl(getPlatformAccessTokenUrl(options.serverUrl), {
    method: 'GET',
    credentials: options.sessionToken ? 'omit' : 'include',
    headers,
    signal: options.signal,
  })
  const body = await response.json().catch(() => null) as { token?: unknown, message?: unknown } | null
  if (!response.ok)
    throw new Error(`Could not obtain a platform access token (${response.status}): ${typeof body?.message === 'string' ? body.message : response.statusText}`)
  if (typeof body?.token !== 'string' || body.token.length === 0)
    throw new Error('The platform token endpoint returned no access token.')
  return body.token
}

export function createPlatformTokenProvider(options: PlatformTokenRequestOptions): () => Promise<string> {
  // Callers invoke this for every new socket so reconnects always use a fresh token.
  return () => fetchPlatformAccessToken(options)
}

export interface PlatformDeviceAuthorization {
  readonly deviceCode: string
  readonly userCode: string
  readonly verificationUri: string
  readonly verificationUriComplete?: string
  readonly expiresIn: number
  readonly interval: number
}

export interface PlatformDeviceAuthorizationOptions {
  readonly serverUrl: string | URL
  readonly clientId: string
  readonly fetchImpl?: PlatformFetch
  readonly signal?: AbortSignal
}

function jsonHeaders(): Headers {
  return new Headers({
    'accept': 'application/json',
    'content-type': 'application/json',
  })
}

export async function requestPlatformDeviceAuthorization(
  options: PlatformDeviceAuthorizationOptions,
): Promise<PlatformDeviceAuthorization> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const response = await fetchImpl(serverPath(options.serverUrl, PLATFORM_DEVICE_CODE_PATH), {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      client_id: options.clientId,
      scope: 'platform.connect',
    }),
    signal: options.signal,
  })
  const body = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok)
    throw new Error(`Could not start platform device authorization (${response.status}): ${typeof body?.error_description === 'string' ? body.error_description : response.statusText}`)

  const deviceCode = body?.device_code
  const userCode = body?.user_code
  const verificationUri = body?.verification_uri
  const expiresIn = body?.expires_in
  const interval = body?.interval
  if (typeof deviceCode !== 'string'
    || typeof userCode !== 'string'
    || typeof verificationUri !== 'string'
    || typeof expiresIn !== 'number'
    || typeof interval !== 'number') {
    throw new TypeError('The platform device authorization response was missing required fields.')
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    ...(typeof body?.verification_uri_complete === 'string'
      ? { verificationUriComplete: body.verification_uri_complete }
      : {}),
    expiresIn,
    interval,
  }
}

export interface PlatformDeviceTokenOptions extends PlatformDeviceAuthorizationOptions {
  readonly deviceCode: string
  readonly expiresIn: number
  readonly interval: number
  readonly sleep?: (delayMs: number) => Promise<void>
  readonly now?: () => number
}

/**
 * Polls Better Auth's device-token endpoint until the signed-in owner approves the
 * code. The result is the Better Auth session bearer, not the short-lived platform JWT.
 */
export async function pollPlatformDeviceToken(options: PlatformDeviceTokenOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const sleep = options.sleep ?? ((delayMs: number) => new Promise(resolve => setTimeout(resolve, delayMs)))
  const now = options.now ?? Date.now
  const deadline = now() + options.expiresIn * 1_000
  let intervalMs = Math.max(1_000, options.interval * 1_000)

  while (now() < deadline) {
    await sleep(intervalMs)
    if (options.signal?.aborted)
      throw new Error('Platform device authorization was cancelled.')
    const response = await fetchImpl(serverPath(options.serverUrl, PLATFORM_DEVICE_TOKEN_PATH), {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        client_id: options.clientId,
        device_code: options.deviceCode,
        grant_type: PLATFORM_DEVICE_GRANT_TYPE,
      }),
      signal: options.signal,
    })
    const body = await response.json().catch(() => null) as Record<string, unknown> | null
    if (response.ok) {
      if (typeof body?.access_token !== 'string' || body.access_token.length === 0)
        throw new Error('The platform device token response returned no access token.')
      return body.access_token
    }
    if (body?.error === 'authorization_pending')
      continue
    if (body?.error === 'slow_down') {
      intervalMs += 5_000
      continue
    }
    throw new Error(`Could not complete platform device authorization (${response.status}): ${typeof body?.error_description === 'string' ? body.error_description : typeof body?.error === 'string' ? body.error : response.statusText}`)
  }
  throw new Error('Platform device authorization expired before the code was approved.')
}

export type SharedTransportOptions = Omit<
  WebSocketPlatformTransportOptions,
  'url' | 'platformId' | 'instanceId' | 'getToken' | 'requestDeduplicator'
>

export interface SharedPlatformPeerOptions {
  readonly serverUrl: string | URL
  readonly masterInstanceId: string
  readonly instanceId: string
  readonly getToken: () => string | Promise<string>
  readonly platformId?: string
  readonly sdks?: readonly SdkDefinition[]
  readonly transport?: SharedTransportOptions
}

export interface SharedPlatformPeer {
  readonly instance: PlatformInstance
  readonly transport: PlatformTransport
  readonly stop: () => Promise<InstanceEndOutcome>
}

/**
 * Starts one explicitly addressed slave peer for web, desktop renderer, or Node.
 * It never discovers or elects a master and never falls back to a local transport.
 */
export async function startSharedPlatformPeer(options: SharedPlatformPeerOptions): Promise<SharedPlatformPeer> {
  const platformId = options.platformId ?? DEFAULT_PLATFORM_ID
  assertPlatformInstanceId(options.instanceId, 'Shared platform instance id')
  assertPlatformInstanceId(options.masterInstanceId, 'Shared platform master instance id')
  if (options.instanceId === options.masterInstanceId)
    throw new RangeError('A shared platform slave and its master must have different instance ids.')
  const requestDeduplicator = createPlatformRequestDeduplicator(options.transport)
  const transport = createWebSocketPlatformTransport({
    ...options.transport,
    url: getPlatformWebSocketUrl(options.serverUrl),
    platformId,
    instanceId: options.instanceId,
    getToken: options.getToken,
    requestDeduplicator,
  })
  const instance = createPlatformInstance({
    platformId,
    instanceId: options.instanceId,
    role: 'slave',
    masterInstanceId: options.masterInstanceId,
    sdks: options.sdks,
    transport,
  })
  try {
    await instance.start()
  }
  catch (error) {
    await instance.stop().catch(() => {})
    throw error
  }
  return {
    instance,
    transport,
    async stop() {
      try {
        return await instance.stop()
      }
      finally {
        requestDeduplicator.clear()
      }
    },
  }
}
