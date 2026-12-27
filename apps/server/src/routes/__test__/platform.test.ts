import type { AddressInfo } from 'node:net'

import type { PlatformRelayServerFrame } from '@proj-airi/server-shared/types'

import { once } from 'node:events'

import { serve } from '@hono/node-server'
import { createPlatformRelayServer } from '@proj-airi/server-runtime/platform'
import { PLATFORM_RELAY_PROTOCOL } from '@proj-airi/server-shared/types'
import { Hono } from 'hono'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'

import { createPlatformWebSocketRoute } from '../platform'

class TestClient {
  readonly messages: PlatformRelayServerFrame[] = []
  private cursor = 0
  private readonly waiters = new Set<() => void>()

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      this.messages.push(JSON.parse(data.toString()) as PlatformRelayServerFrame)
      for (const wake of this.waiters)
        wake()
      this.waiters.clear()
    })
  }

  static async connect(url: string): Promise<TestClient> {
    const ws = new WebSocket(url)
    await once(ws, 'open')
    return new TestClient(ws)
  }

  send(frame: unknown): void {
    this.ws.send(JSON.stringify(frame))
  }

  async next(): Promise<PlatformRelayServerFrame> {
    while (this.cursor >= this.messages.length) {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Timed out waiting for a relay frame.')), 2_000)
        this.waiters.add(() => {
          clearTimeout(timeout)
          resolve()
        })
      })
    }
    return this.messages[this.cursor++]!
  }

  close(): void {
    this.ws.close()
  }
}

const relay = createPlatformRelayServer({
  heartbeatIntervalMs: 100_000,
  async verifyToken(token) {
    if (token !== 'valid-token')
      return { ok: false, code: 'invalid' }
    return {
      ok: true,
      principal: {
        issuer: 'https://auth.example.test',
        userId: 'user-1',
        platformId: 'ai.moeru.airi',
        scopes: ['platform.connect'],
      },
    }
  },
})

const app = new Hono()
app.get('/api/platform/ws', createPlatformWebSocketRoute(relay))

const websocketServer = new WebSocketServer({ noServer: true })
const server = serve({
  fetch: app.fetch,
  port: 0,
  hostname: '127.0.0.1',
  websocket: { server: websocketServer },
})

const clients: TestClient[] = []

async function connect(): Promise<TestClient> {
  if (!server.listening)
    await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const client = await TestClient.connect(`ws://127.0.0.1:${port}/api/platform/ws`)
  clients.push(client)
  return client
}

function hello(token: string, instanceId: string): unknown {
  return {
    protocol: PLATFORM_RELAY_PROTOCOL,
    type: 'hello',
    token,
    platformId: 'ai.moeru.airi',
    instanceId,
  }
}

function waitForClose(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED)
    return Promise.resolve()
  return once(ws, 'close').then(() => undefined)
}

describe('platform WebSocket route', () => {
  afterEach(() => {
    for (const client of clients.splice(0))
      client.close()
  })

  it('serves authenticated platform peers and routes through the hosted relay', async () => {
    await new Promise(resolve => (server.listening ? resolve(undefined) : server.once('listening', () => resolve(undefined))))

    const master = await connect()
    master.send(hello('valid-token', 'desktop-master'))
    expect(await master.next()).toMatchObject({
      type: 'welcome',
      instanceId: 'desktop-master',
      peers: [],
    })

    const web = await connect()
    web.send(hello('valid-token', 'web-1'))
    expect(await web.next()).toMatchObject({
      type: 'welcome',
      instanceId: 'web-1',
      peers: ['desktop-master'],
    })
    expect(await master.next()).toMatchObject({
      type: 'peers',
      peers: ['web-1'],
    })

    master.send({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'request',
      messageId: 'message-1',
      to: 'web-1',
      payload: 'encoded-platform-request',
    })
    expect(await web.next()).toMatchObject({
      type: 'request',
      from: 'desktop-master',
      to: 'web-1',
      messageId: 'message-1',
      payload: 'encoded-platform-request',
    })

    web.send({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'reply',
      messageId: 'message-1',
      to: 'desktop-master',
      payload: 'encoded-platform-reply',
    })
    expect(await master.next()).toMatchObject({
      type: 'reply',
      from: 'web-1',
      to: 'desktop-master',
      messageId: 'message-1',
      payload: 'encoded-platform-reply',
    })
  })

  it('rejects an invalid token before it enters the room', async () => {
    await new Promise(resolve => (server.listening ? resolve(undefined) : server.once('listening', () => resolve(undefined))))
    const client = await connect()
    client.send(hello('not-valid', 'unknown-instance'))
    expect(await client.next()).toMatchObject({
      type: 'error',
      code: 'unauthorized',
    })
    await waitForClose(client.ws)
  })

  afterAll(async () => {
    for (const client of clients.splice(0))
      client.close()
    relay.close()
    websocketServer.close()
    if (server.listening)
      await new Promise<void>(resolve => server.close(() => resolve()))
  })
})
