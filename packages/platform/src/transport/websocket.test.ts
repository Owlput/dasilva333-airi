import type { AddressInfo } from 'node:net'

import type { PlatformRelayRequestFrame } from '@proj-airi/server-shared/types'

import type { PlatformTransportListener, PlatformWireHandler } from '../transport'

import { createServer } from 'node:http'

import { createPlatformRelayServer } from '@proj-airi/server-runtime/platform'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'

import { createWebSocketPlatformTransport } from './websocket'

const platformId = 'ai.moeru.airi'
const encoder = new TextEncoder()

interface RelayHarness {
  readonly url: string
  close: () => Promise<void>
}

interface TrackedTransport {
  readonly transport: ReturnType<typeof createWebSocketPlatformTransport>
  readonly sent: PlatformRelayRequestFrame[]
  readonly sockets: WebSocket[]
  readonly listener?: PlatformTransportListener
}

const cleanups: Array<() => Promise<void> | void> = []

async function startRelay(): Promise<RelayHarness> {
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
    url: `ws://127.0.0.1:${port}`,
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

function createTrackedTransport(
  url: string,
  instanceId: string,
  options: Partial<Parameters<typeof createWebSocketPlatformTransport>[0]> = {},
): TrackedTransport {
  const sent: PlatformRelayRequestFrame[] = []
  const sockets: WebSocket[] = []
  const transport = createWebSocketPlatformTransport({
    url,
    instanceId,
    platformId,
    getToken: () => 'valid-token',
    heartbeatIntervalMs: 100_000,
    requestTimeoutMs: 2_000,
    reconnectDelayMs: 20,
    maxReconnectDelayMs: 20,
    createSocket: (target) => {
      const socket = new WebSocket(target)
      sockets.push(socket)
      const originalSend = socket.send.bind(socket)
      Object.defineProperty(socket, 'send', {
        value(data: string) {
          try {
            const frame = JSON.parse(data) as { type?: string }
            if (frame.type === 'request')
              sent.push(frame as PlatformRelayRequestFrame)
          }
          catch {}
          return originalSend(data)
        },
      })
      return socket
    },
    ...options,
  })
  return { transport, sent, sockets }
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!await condition()) {
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for the platform transport condition after ${timeoutMs} ms.`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function listen(tracked: TrackedTransport, handler: PlatformWireHandler): Promise<void> {
  const listener = await tracked.transport.listen(handler)
  ;(tracked as { listener?: PlatformTransportListener }).listener = listener
  cleanups.push(() => listener.close())
}

let relay: RelayHarness

beforeEach(async () => {
  relay = await startRelay()
  cleanups.push(() => relay.close())
})

afterEach(async () => {
  while (cleanups.length > 0)
    await cleanups.pop()!()
})

describe('webSocket platform transport', () => {
  it('lists the authenticated room and round-trips typed-array wire values over real sockets', async () => {
    const target = createTrackedTransport(relay.url, 'target')
    const caller = createTrackedTransport(relay.url, 'caller')
    let seenFrom: string | undefined
    await listen(target, async (from, request) => {
      seenFrom = from
      expect(request.type).toBe('exchange')
      if (request.type === 'exchange')
        expect(request.message).toEqual(new Uint8Array([9, 8]))
      return { outcome: 'message', message: new Uint8Array([1, 2, 3]) }
    })
    await listen(caller, async () => ({ outcome: 'communicationWithdrawn' }))

    expect(caller.transport.listPeerIds()).toEqual(['target'])
    await expect(caller.transport.request('target', {
      type: 'exchange',
      grantId: 'grant-1',
      message: new Uint8Array([9, 8]),
    })).resolves.toEqual({
      outcome: 'message',
      message: new Uint8Array([1, 2, 3]),
    })
    expect(seenFrom).toBe('caller')
    expect(caller.transport.listPeerIds()).toEqual(['target'])
  })

  it('calls the handler once for a repeated message id, including after the caller reconnects', async () => {
    let clock = 1_800_000_000_000
    const target = createTrackedTransport(relay.url, 'target', {
      dedupeRetentionMs: 1_000,
      now: () => clock,
    })
    const caller = createTrackedTransport(relay.url, 'caller', {
      createMessageId: () => 'fixed-message-id',
    })
    let calls = 0
    await listen(target, async () => {
      calls += 1
      return { outcome: 'message', message: new Uint8Array([calls]) }
    })
    await listen(caller, async () => ({ outcome: 'communicationWithdrawn' }))

    const request = { type: 'exchange', grantId: 'grant-1', message: new Uint8Array([7]) } as const
    await expect(caller.transport.request('target', request)).resolves.toEqual({
      outcome: 'message',
      message: new Uint8Array([1]),
    })
    expect(calls).toBe(1)

    const socket = caller.sockets.at(-1)!
    socket.close(4000, 'test-reconnect')
    await waitFor(async () => caller.sockets.length > 1 && (await caller.transport.listPeerIds()).includes('target'), 2_000)
    await expect(caller.transport.request('target', request)).resolves.toEqual({
      outcome: 'message',
      message: new Uint8Array([1]),
    })
    expect(calls).toBe(1)

    clock += 1_001
    await expect(caller.transport.request('target', request)).resolves.toMatchObject({
      outcome: 'unknown',
      reason: expect.stringContaining('expired'),
    })
    expect(calls).toBe(1)
  })

  it('retries a pending request after reconnect with the same message id and does not execute twice', async () => {
    const target = createTrackedTransport(relay.url, 'target')
    const caller = createTrackedTransport(relay.url, 'caller', { requestTimeoutMs: 1_000 })
    let calls = 0
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const handlerStarted = new Promise<void>((resolve) => {
      started = resolve
    })

    await listen(target, async () => {
      calls += 1
      started()
      await gate
      return { outcome: 'message', message: encoder.encode('completed once') }
    })
    await listen(caller, async () => ({ outcome: 'communicationWithdrawn' }))

    const pending = caller.transport.request('target', {
      type: 'exchange',
      grantId: 'grant-1',
      message: encoder.encode('retry me'),
    })
    await handlerStarted
    caller.sockets.at(-1)!.close(4000, 'drop-the-reply')

    await waitFor(() => caller.sent.length >= 2, 1_000)
    expect(caller.sent[0]!.messageId).toBe(caller.sent[1]!.messageId)
    release()
    await expect(pending).resolves.toEqual({
      outcome: 'message',
      message: encoder.encode('completed once'),
    })
    expect(calls).toBe(1)
  })

  it('fails pending requests as unavailable when the transport is closed', async () => {
    const target = createTrackedTransport(relay.url, 'target')
    const caller = createTrackedTransport(relay.url, 'caller', { requestTimeoutMs: 10_000 })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await listen(target, async () => {
      await gate
      return { outcome: 'communicationWithdrawn' }
    })
    await listen(caller, async () => ({ outcome: 'communicationWithdrawn' }))

    const pending = caller.transport.request('target', {
      type: 'exchange',
      grantId: 'grant-1',
      message: new Uint8Array([1]),
    })
    await caller.listener!.close()
    await expect(pending).resolves.toMatchObject({ outcome: 'unavailable' })
    release()
  })

  it('replays a pending request when its target reconnects on the same socket', async () => {
    const target = createTrackedTransport(relay.url, 'target')
    const caller = createTrackedTransport(relay.url, 'caller')
    let calls = 0
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const handlerStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    await listen(target, async () => {
      calls += 1
      started()
      await gate
      return { outcome: 'message', message: encoder.encode('target reconnected') }
    })
    await listen(caller, async () => ({ outcome: 'communicationWithdrawn' }))

    const pending = caller.transport.request('target', {
      type: 'exchange',
      grantId: 'grant-1',
      message: encoder.encode('same request'),
    })
    await handlerStarted
    target.sockets.at(-1)!.close(4000, 'target-reconnect')

    await waitFor(() => caller.sent.length >= 2, 1_000)
    expect(caller.sent[0]!.messageId).toBe(caller.sent[1]!.messageId)
    release()
    await expect(pending).resolves.toEqual({
      outcome: 'message',
      message: encoder.encode('target reconnected'),
    })
    expect(calls).toBe(1)
    await waitFor(async () => (await caller.transport.listPeerIds()).includes('target'), 1_000)
  })
})
