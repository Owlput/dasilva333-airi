import type { PlatformRelayServerFrame } from '@proj-airi/server-shared/types'

import type { PlatformRelayConnection, PlatformRelayServer } from './relay'
import type { PlatformTokenVerificationResult } from './verifier'

import { PLATFORM_RELAY_PROTOCOL } from '@proj-airi/server-shared/types'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createPlatformRelayServer } from './relay'

const issuer = 'https://auth.example.test'
const platformId = 'ai.moeru.airi'

interface FakeSocket {
  readonly sent: PlatformRelayServerFrame[]
  readonly closes: Array<{ code?: number, reason?: string }>
  readonly socket: {
    send: (data: string) => void
    close: (code?: number, reason?: string) => void
  }
}

function socket(): FakeSocket {
  const sent: PlatformRelayServerFrame[] = []
  const closes: Array<{ code?: number, reason?: string }> = []
  return {
    sent,
    closes,
    socket: {
      send(data) {
        sent.push(JSON.parse(data) as PlatformRelayServerFrame)
      },
      close(code, reason) {
        closes.push({ code, reason })
      },
    },
  }
}

function tokenFor(userId: string, options: { platformId?: string, issuer?: string } = {}): string {
  return `token|${userId}|${options.issuer ?? issuer}|${options.platformId ?? platformId}`
}

async function verifyToken(token: string): Promise<PlatformTokenVerificationResult> {
  const [prefix, userId, tokenIssuer, tokenPlatformId, extra] = token.split('|')
  if (prefix !== 'token' || !userId || !tokenIssuer || !tokenPlatformId || extra !== undefined)
    return { ok: false, code: 'invalid' }
  if (tokenPlatformId !== platformId)
    return { ok: false, code: 'wrong-platform' }
  return {
    ok: true,
    principal: {
      issuer: tokenIssuer,
      userId,
      platformId: tokenPlatformId,
      scopes: ['platform.connect'],
    },
  }
}

function hello(token: string, instanceId: string, protocol = PLATFORM_RELAY_PROTOCOL): string {
  return JSON.stringify({
    protocol,
    type: 'hello',
    token,
    platformId,
    instanceId,
  })
}

function request(messageId: string, to: string, payload = 'payload', from?: string): string {
  return JSON.stringify({
    protocol: PLATFORM_RELAY_PROTOCOL,
    type: 'request',
    messageId,
    to,
    payload,
    ...(from ? { from } : {}),
  })
}

function reply(messageId: string, to: string, payload = 'reply'): string {
  return JSON.stringify({
    protocol: PLATFORM_RELAY_PROTOCOL,
    type: 'reply',
    messageId,
    to,
    payload,
  })
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('platform relay', () => {
  let now: number
  let relay: PlatformRelayServer
  let connections: PlatformRelayConnection[]

  beforeEach(() => {
    now = 1_800_000_000_000
    connections = []
    relay = createPlatformRelayServer({
      verifyToken,
      now: () => now,
      handshakeTimeoutMs: 1_000,
      heartbeatIntervalMs: 100_000,
      peerTimeoutMs: 2_000,
    })
  })

  afterEach(() => {
    relay.close()
  })

  function attach(fake: FakeSocket): PlatformRelayConnection {
    const connection = relay.attach(fake.socket)
    connections.push(connection)
    return connection
  }

  async function join(fake: FakeSocket, token: string, instanceId: string): Promise<PlatformRelayConnection> {
    const connection = attach(fake)
    connection.receive(hello(token, instanceId))
    await flush()
    return connection
  }

  it('authenticates, lists room presence, and routes request/reply with server-owned from', async () => {
    const master = socket()
    const web = socket()
    const masterConnection = await join(master, tokenFor('user-1'), 'desktop-master')
    expect(master.sent[0]).toEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'welcome',
      instanceId: 'desktop-master',
      peers: [],
    })

    await join(web, tokenFor('user-1'), 'web-1')
    expect(master.sent.at(-1)).toEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'peers',
      peers: ['web-1'],
    })
    expect(web.sent[0]).toEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'welcome',
      instanceId: 'web-1',
      peers: ['desktop-master'],
    })

    // The client includes a spoofed from field; the relay must discard it.
    masterConnection.receive(request('m-1', 'web-1', 'opaque-request', 'desktop-master'))
    expect(web.sent.at(-1)).toEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'request',
      from: 'desktop-master',
      to: 'web-1',
      messageId: 'm-1',
      payload: 'opaque-request',
    })

    connections[1]!.receive(reply('m-1', 'desktop-master', 'opaque-reply'))
    expect(master.sent.at(-1)).toEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'reply',
      from: 'web-1',
      to: 'desktop-master',
      messageId: 'm-1',
      payload: 'opaque-reply',
    })
  })

  it('rejects missing or invalid credentials and never lets a failed peer address the room', async () => {
    const member = socket()
    await join(member, tokenFor('user-1'), 'desktop-master')
    member.sent.length = 0

    const invalid = socket()
    attach(invalid).receive(request('m-1', 'desktop-master'))
    expect(invalid.sent.at(-1)).toMatchObject({ type: 'error', code: 'bad-frame' })
    expect(invalid.closes.at(-1)).toEqual({ code: 1008, reason: 'handshake-required' })

    const unauthorized = socket()
    attach(unauthorized).receive(hello('not-a-token', 'web-1'))
    await flush()
    expect(unauthorized.sent.at(-1)).toMatchObject({ type: 'error', code: 'unauthorized' })
    expect(unauthorized.closes.at(-1)).toEqual({ code: 4401, reason: 'unauthorized' })
    expect(member.sent).toEqual([])
  })

  it('isolates different users and platforms, including direct target attempts', async () => {
    const alice = socket()
    const bob = socket()
    await join(alice, tokenFor('user-a'), 'desktop-a')
    await join(bob, tokenFor('user-b'), 'desktop-b')

    expect(bob.sent[0]).toMatchObject({ type: 'welcome', peers: [] })
    expect(alice.sent.some(frame => frame.type === 'peers')).toBe(false)

    connections[1]!.receive(request('m-1', 'desktop-a'))
    expect(bob.sent.at(-1)).toMatchObject({
      type: 'error',
      code: 'unavailable',
      messageId: 'm-1',
    })
    expect(alice.sent.some(frame => frame.type === 'request')).toBe(false)

    const wrongPlatform = socket()
    attach(wrongPlatform).receive(hello(tokenFor('user-a', { platformId: 'another-platform' }), 'wrong-platform'))
    await flush()
    expect(wrongPlatform.sent.at(-1)).toMatchObject({ type: 'error', code: 'unauthorized' })
    expect(wrongPlatform.closes.at(-1)).toEqual({ code: 4401, reason: 'unauthorized' })
  })

  it('rejects a duplicate instance id without displacing the existing connection', async () => {
    const first = socket()
    const duplicate = socket()
    const firstConnection = await join(first, tokenFor('user-1'), 'desktop-master')
    await join(duplicate, tokenFor('user-1'), 'desktop-master')

    expect(duplicate.sent.at(-1)).toMatchObject({ type: 'error', code: 'duplicate-instance' })
    expect(duplicate.closes.at(-1)).toEqual({ code: 4409, reason: 'duplicate-instance' })

    const web = socket()
    await join(web, tokenFor('user-1'), 'web-1')
    firstConnection.receive(request('m-1', 'web-1'))
    expect(web.sent.at(-1)).toMatchObject({ type: 'request', from: 'desktop-master', messageId: 'm-1' })
  })

  it('removes closed peers, broadcasts presence, and reports unavailable targets', async () => {
    const master = socket()
    const web = socket()
    const masterConnection = await join(master, tokenFor('user-1'), 'desktop-master')
    const webConnection = await join(web, tokenFor('user-1'), 'web-1')
    master.sent.length = 0

    webConnection.close()
    expect(master.sent.at(-1)).toEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'peers',
      peers: [],
    })

    masterConnection.receive(request('m-2', 'web-1'))
    expect(master.sent.at(-1)).toMatchObject({
      type: 'error',
      code: 'unavailable',
      messageId: 'm-2',
    })
  })

  it('returns unavailable when forwarding to a peer throws and removes the failed peer', async () => {
    const master = socket()
    const web = socket()
    const masterConnection = await join(master, tokenFor('user-1'), 'desktop-master')
    await join(web, tokenFor('user-1'), 'web-1')
    const originalSend = web.socket.send
    web.socket.send = () => {
      throw new Error('The socket is closing.')
    }

    masterConnection.receive(request('m-failed-send', 'web-1'))
    expect(master.sent).toContainEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'error',
      code: 'unavailable',
      message: 'Platform peer "web-1" disconnected before it could receive the request.',
      messageId: 'm-failed-send',
    })
    expect(master.sent).toContainEqual({
      protocol: PLATFORM_RELAY_PROTOCOL,
      type: 'peers',
      peers: [],
    })
    expect(web.closes.at(-1)).toEqual({ code: 1011, reason: 'send-failed' })
    web.socket.send = originalSend
  })

  it('answers ping and expires silently dead peers through sweep', async () => {
    const master = socket()
    const masterConnection = await join(master, tokenFor('user-1'), 'desktop-master')

    masterConnection.receive(JSON.stringify({ protocol: PLATFORM_RELAY_PROTOCOL, type: 'ping' }))
    expect(master.sent.at(-1)).toEqual({ protocol: PLATFORM_RELAY_PROTOCOL, type: 'pong' })

    now += 2_001
    relay.sweep()
    expect(master.sent.at(-1)).toMatchObject({ type: 'error', code: 'heartbeat-timeout' })
    expect(master.closes.at(-1)).toEqual({ code: 4408, reason: 'heartbeat-timeout' })
  })

  it('expires a socket that never completes the hello handshake', async () => {
    const silent = socket()
    attach(silent)
    now += 1_001
    relay.sweep()
    expect(silent.sent.at(-1)).toMatchObject({ type: 'error', code: 'handshake-timeout' })
    expect(silent.closes.at(-1)).toEqual({ code: 4408, reason: 'handshake-timeout' })
  })

  it('refuses oversized frames and protocol mismatches', async () => {
    relay.close()
    relay = createPlatformRelayServer({
      verifyToken,
      maxFrameCharacters: 100,
      heartbeatIntervalMs: 100_000,
    })
    const oversized = socket()
    attach(oversized).receive(`{"protocol":1,"type":"ping","padding":"${'x'.repeat(120)}"}`)
    expect(oversized.sent.at(-1)).toMatchObject({ type: 'error', code: 'too-large' })
    expect(oversized.closes.at(-1)).toEqual({ code: 1008, reason: 'frame-too-large' })

    relay.close()
    relay = createPlatformRelayServer({ verifyToken, heartbeatIntervalMs: 100_000 })
    const wrongProtocol = socket()
    attach(wrongProtocol).receive(hello(tokenFor('user-1'), 'desktop-master', 2))
    await flush()
    expect(wrongProtocol.sent.at(-1)).toMatchObject({ type: 'error', code: 'bad-frame' })
  })

  it('closes every peer when the relay stops', async () => {
    const master = socket()
    await join(master, tokenFor('user-1'), 'desktop-master')
    relay.close()
    expect(master.closes.at(-1)).toEqual({ code: 1001, reason: 'relay-closed' })
  })
})
