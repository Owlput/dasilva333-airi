import type { AddressInfo } from 'node:net'

import { createServer } from 'node:http'

import { createPlatformRelayServer } from '@proj-airi/server-runtime/platform'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'

import { createPlatformInstance } from './instance'
import {
  createPlatformTokenProvider,
  fetchPlatformAccessToken,
  getPlatformAccessTokenUrl,
  getPlatformWebSocketUrl,
  isValidPlatformInstanceId,
  pollPlatformDeviceToken,
  startSharedPlatformPeer,
} from './shared-room'
import { createWebSocketPlatformTransport } from './transport/websocket'

const platformId = 'ai.moeru.airi'
const masterInstanceId = 'desktop-7f3e2c1b-master'
const headlessInstanceId = 'headless-5d9c6a0e'
const token = 'valid-platform-token'
const encoder = new TextEncoder()
const cleanups: Array<() => Promise<void> | void> = []

async function startRelay(): Promise<{ httpUrl: string, close: () => Promise<void> }> {
  const relay = createPlatformRelayServer({
    heartbeatIntervalMs: 100_000,
    async verifyToken(accessToken) {
      if (accessToken !== token)
        return { ok: false, code: 'invalid' }
      return {
        ok: true,
        principal: {
          issuer: 'https://auth.example.test',
          userId: 'user-1',
          platformId,
          scopes: ['platform.connect'],
        },
      }
    },
  })
  const server = createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (socket) => {
    const connection = relay.attach({
      send: data => socket.send(data),
      close: (code, reason) => socket.close(code, reason),
    })
    socket.on('message', data => connection.receive(data.toString()))
    socket.on('close', () => connection.close())
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const { port } = server.address() as AddressInfo
  return {
    httpUrl: `http://127.0.0.1:${port}`,
    async close() {
      relay.close()
      await new Promise<void>((resolve) => {
        wss.close(() => resolve())
      })
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}

let relay: Awaited<ReturnType<typeof startRelay>>

beforeEach(async () => {
  relay = await startRelay()
  cleanups.push(() => relay.close())
})

afterEach(async () => {
  while (cleanups.length > 0)
    await cleanups.pop()!()
})

describe('shared platform room helpers', () => {
  it('builds HTTP token and WebSocket URLs from a deployment base path', () => {
    expect(getPlatformAccessTokenUrl('https://airi.example.test/app/')).toBe('https://airi.example.test/app/api/auth/token')
    expect(getPlatformWebSocketUrl('https://airi.example.test/app')).toBe('wss://airi.example.test/app/api/platform/ws')
    expect(isValidPlatformInstanceId('desktop-7f3e:master@west')).toBe(true)
    expect(isValidPlatformInstanceId('')).toBe(false)
    expect(isValidPlatformInstanceId('two words')).toBe(false)
  })

  it('exchanges the ambient browser session with credentials included and accepts an explicit bearer session', async () => {
    const calls: Array<{ url: string, credentials: RequestCredentials | undefined, authorization: string | null }> = []
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: input.toString(),
        credentials: init?.credentials,
        authorization: new Headers(init?.headers).get('authorization'),
      })
      return Response.json({ token: 'signed-platform-jwt' })
    }
    await expect(fetchPlatformAccessToken({
      serverUrl: 'https://airi.example.test/',
      fetchImpl: fetchImpl as typeof fetch,
    })).resolves.toBe('signed-platform-jwt')
    await expect(fetchPlatformAccessToken({
      serverUrl: 'https://airi.example.test/',
      sessionToken: 'better-auth-session',
      fetchImpl: fetchImpl as typeof fetch,
    })).resolves.toBe('signed-platform-jwt')
    expect(calls).toEqual([
      {
        url: 'https://airi.example.test/api/auth/token',
        credentials: 'include',
        authorization: null,
      },
      {
        url: 'https://airi.example.test/api/auth/token',
        credentials: 'omit',
        authorization: 'Bearer better-auth-session',
      },
    ])
    expect(createPlatformTokenProvider({ serverUrl: 'https://airi.example.test', fetchImpl: fetchImpl as typeof fetch }))
      .toBeTypeOf('function')
  })

  it('polls a pending device authorization until the approved token is issued', async () => {
    const answers = [
      new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400 }),
      new Response(JSON.stringify({ error: 'slow_down' }), { status: 400 }),
      new Response(JSON.stringify({ access_token: 'device-session-token', token_type: 'Bearer' })),
    ]
    let clock = 0
    const delays: number[] = []
    const accessToken = await pollPlatformDeviceToken({
      serverUrl: 'https://airi.example.test',
      clientId: 'airi-headless',
      deviceCode: 'device-code',
      expiresIn: 600,
      interval: 5,
      now: () => clock,
      sleep: async (delay) => {
        delays.push(delay)
        clock += delay
      },
      fetchImpl: (async () => answers.shift()!) as typeof fetch,
    })
    expect(accessToken).toBe('device-session-token')
    expect(delays).toEqual([5_000, 5_000, 10_000])
  })

  it('starts a headless peer that joins the explicit desktop master and preserves grant semantics', async () => {
    const masterTransport = createWebSocketPlatformTransport({
      url: getPlatformWebSocketUrl(relay.httpUrl),
      platformId,
      instanceId: masterInstanceId,
      getToken: () => token,
    })
    const master = createPlatformInstance({
      platformId,
      instanceId: masterInstanceId,
      role: 'master',
      transport: masterTransport,
      sdks: [{
        identity: 'desktop-echo',
        declaration: { service: 'desktop-echo' },
        start: () => ({
          receive: message => message,
        }),
      }],
    })
    await master.start()
    cleanups.push(() => master.stop().then(() => undefined))

    const headless = await startSharedPlatformPeer({
      serverUrl: relay.httpUrl,
      platformId,
      masterInstanceId,
      instanceId: headlessInstanceId,
      getToken: () => token,
    })
    cleanups.push(async () => {
      await headless.stop()
    })

    const view = await headless.instance.enumerate()
    expect(view).toMatchObject({
      reportingInstanceId: masterInstanceId,
      complete: true,
    })
    expect(view.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ instanceId: masterInstanceId, roles: ['master'], reachability: 'reachable' }),
      expect.objectContaining({ instanceId: headlessInstanceId, roles: ['slave'], reachability: 'reachable' }),
    ]))

    const request = await headless.instance.requestCommunication({
      platformInstanceId: masterInstanceId,
      sdkIdentity: 'desktop-echo',
    })
    if (request.outcome !== 'granted')
      throw new Error(`Expected a grant, got ${request.outcome}: ${request.reason}`)
    const payload = encoder.encode('headless -> desktop over relay')
    await expect(request.grant.exchange(payload)).resolves.toEqual({
      outcome: 'message',
      message: payload,
    })

    await master.stop()
    const peerRemovedDeadline = Date.now() + 2_000
    while ((await headless.transport.listPeerIds()).includes(masterInstanceId)) {
      if (Date.now() > peerRemovedDeadline)
        throw new Error('The relay did not publish peer removal after the master stopped.')
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const withoutMaster = await headless.instance.enumerate()
    expect(withoutMaster.complete).toBe(false)
    expect(withoutMaster.reportingInstanceId).toBe(headlessInstanceId)
    expect(headless.instance.role).toBe('slave')
    expect(headless.instance.masterInstanceId).toBe(masterInstanceId)
  })
})
