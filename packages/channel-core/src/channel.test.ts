import type { ChannelAuthenticator, ChannelClientTransport, ChannelDispatcher, ChannelEnvelope } from './types'

import { describe, expect, it } from 'vitest'

import { createChannelClient } from './client'
import { createInMemoryChannel } from './memory'
import { createChannelServer } from './server'
import { ChannelControlEvent } from './types'

function setup(options: { authenticate?: ChannelAuthenticator, dispatch?: ChannelDispatcher } = {}) {
  const server = createChannelServer({
    authenticate: options.authenticate ?? (request => request.token === 'host-token' || request.token === 'presenter-token'),
    dispatch: options.dispatch,
  })
  const memory = createInMemoryChannel(server)
  return { memory, server }
}

function createClient(
  memory: ReturnType<typeof setup>['memory'],
  options: { token?: string, name: string, purpose?: string },
) {
  return createChannelClient({
    autoConnect: false,
    name: options.name,
    purpose: options.purpose,
    token: options.token,
    transport: memory.createClientTransport(),
  })
}

function collect(transport: ChannelClientTransport) {
  const envelopes: ChannelEnvelope[] = []
  transport.onMessage(envelope => envelopes.push(envelope))
  return envelopes
}

function recorded() {
  let closed = false
  return {
    isClosed: () => closed,
    markClosed: () => {
      closed = true
    },
  }
}

describe('channel core', () => {
  it('authenticates, announces, and exposes the peer to the host', async () => {
    const { memory, server } = setup()
    const host = createClient(memory, { name: 'airi-host', token: 'host-token' })
    const presenter = createClient(memory, { name: 'airi-web-presenter', purpose: 'presenter', token: 'presenter-token' })

    await host.connect()
    await presenter.connect()
    await Promise.all([
      host.waitForAuthentication(),
      presenter.waitForAuthentication(),
    ])

    const peers = server.getPeers()
    expect(peers).toHaveLength(2)
    expect(peers.map(peer => peer.name).sort()).toEqual(['airi-host', 'airi-web-presenter'])
    expect(peers.every(peer => peer.authenticated)).toBe(true)

    const presenterPeer = peers.find(peer => peer.name === 'airi-web-presenter')
    expect(presenterPeer?.purpose).toBe('presenter')
    expect(presenterPeer?.identity?.id).toBeTypeOf('string')
  })

  it('rejects an invalid token, reports the reason, and drops the connection', async () => {
    const { memory, server } = setup()
    const transport = memory.createClientTransport()
    const envelopes = collect(transport)
    const close = recorded()
    transport.onClose(close.markClosed)

    await transport.connect()
    await transport.send({
      type: ChannelControlEvent.Authenticate,
      data: { token: 'nope' },
    })

    expect(envelopes).toContainEqual({
      type: ChannelControlEvent.Error,
      data: { message: 'invalid token' },
    })
    expect(close.isClosed()).toBe(true)
    expect(server.getPeers()).toHaveLength(0)
  })

  it('never sends to an unauthenticated peer and refuses its traffic', async () => {
    const { memory } = setup()
    const host = createClient(memory, { name: 'airi-host', token: 'host-token' })
    const raw = memory.createClientTransport()
    const rawEnvelopes = collect(raw)

    await raw.connect()
    await host.connect()
    await host.waitForAuthentication()

    await host.send({
      type: 'input:text',
      data: { text: 'secret' },
    })
    expect(rawEnvelopes).toEqual([])

    await raw.send({
      type: 'input:text',
      data: { text: 'uninvited' },
    })
    expect(rawEnvelopes).toContainEqual({
      type: ChannelControlEvent.Error,
      data: { message: 'not authenticated' },
    })
  })

  it('fans out to authenticated peers without echoing to the sender', async () => {
    const { memory } = setup()
    const host = createClient(memory, { name: 'airi-host', token: 'host-token' })
    const presenter = createClient(memory, { name: 'airi-web-presenter', token: 'presenter-token' })

    await host.connect()
    await presenter.connect()
    await Promise.all([
      host.waitForAuthentication(),
      presenter.waitForAuthentication(),
    ])

    const hostReceived: ChannelEnvelope[] = []
    const presenterReceived: ChannelEnvelope[] = []
    host.onEvent('input:text', envelope => hostReceived.push(envelope))
    presenter.onEvent('input:text', envelope => presenterReceived.push(envelope))

    await host.send({
      type: 'input:text',
      data: { text: 'hello' },
    })

    expect(hostReceived).toEqual([])
    expect(presenterReceived).toHaveLength(1)
    expect(presenterReceived[0]?.data).toEqual({ text: 'hello' })
  })

  it('broadcasts from the server only to authenticated peers', async () => {
    const { memory, server } = setup()
    const presenter = createClient(memory, { name: 'airi-web-presenter', token: 'presenter-token' })
    const raw = memory.createClientTransport()
    const rawEnvelopes = collect(raw)

    await raw.connect()
    await presenter.connect()
    await presenter.waitForAuthentication()

    const received: ChannelEnvelope[] = []
    presenter.onEvent('stage:speaking', envelope => received.push(envelope))

    server.broadcast({
      type: 'stage:speaking',
      data: { mouthOpenSize: 1 },
    })

    expect(received).toHaveLength(1)
    expect(rawEnvelopes).toEqual([])
  })

  it('lets a dispatcher target one peer or drop the envelope', async () => {
    const targeted = setup({
      dispatch: (_envelope, from, peers) => ({
        targetIds: [
          ...peers.values(),
        ]
          .filter(peer => peer.id !== from.id && peer.name === 'airi-web-presenter')
          .map(peer => peer.id),
        type: 'targets',
      }),
    })
    const host = createClient(targeted.memory, { name: 'airi-host', token: 'host-token' })
    const presenter = createClient(targeted.memory, { name: 'airi-web-presenter', token: 'presenter-token' })
    const observer = createClient(targeted.memory, { name: 'airi-web-observer', token: 'presenter-token' })

    for (const client of [host, presenter, observer]) {
      await client.connect()
      await client.waitForAuthentication()
    }

    const presenterReceived: ChannelEnvelope[] = []
    const observerReceived: ChannelEnvelope[] = []
    presenter.onEvent('stage:profile', envelope => presenterReceived.push(envelope))
    observer.onEvent('stage:profile', envelope => observerReceived.push(envelope))

    await host.send({
      type: 'stage:profile',
      data: { modelId: 'live2d-1' },
    })

    expect(presenterReceived).toHaveLength(1)
    expect(observerReceived).toEqual([])
  })

  it('drops everything when the dispatcher says so', async () => {
    const { memory } = setup({
      dispatch: () => ({ type: 'drop' }),
    })
    const host = createClient(memory, { name: 'airi-host', token: 'host-token' })
    const presenter = createClient(memory, { name: 'airi-web-presenter', token: 'presenter-token' })

    await host.connect()
    await presenter.connect()
    await Promise.all([
      host.waitForAuthentication(),
      presenter.waitForAuthentication(),
    ])

    const received: ChannelEnvelope[] = []
    presenter.onEvent('input:text', envelope => received.push(envelope))

    await host.send({
      type: 'input:text',
      data: { text: 'dropped' },
    })

    expect(received).toEqual([])
  })

  it('serializes an async authenticator ahead of pipelined traffic', async () => {
    const { memory } = setup({
      authenticate: async (request) => {
        // A microtask is enough to prove the queue, and keeps the suite free of
        // timer assumptions.
        await Promise.resolve()
        return request.token === 'slow-token'
      },
    })
    const host = createClient(memory, { name: 'airi-host', token: 'slow-token' })
    await host.connect()
    await host.waitForAuthentication()

    const received: ChannelEnvelope[] = []
    host.onEvent('input:text', envelope => received.push(envelope))

    const raw = memory.createClientTransport()
    await raw.connect()

    // Deliberately pipeline the two sends without awaiting the first: the core
    // must finish authenticating before it evaluates the second envelope.
    const authenticating = raw.send({
      type: ChannelControlEvent.Authenticate,
      data: { token: 'slow-token' },
    })
    const pipelined = raw.send({
      type: 'input:text',
      data: { text: 'early' },
    })
    await Promise.all([authenticating, pipelined])

    expect(received).toHaveLength(1)
    expect(received[0]?.data).toEqual({ text: 'early' })
  })

  it('removes the peer and notifies on disconnect', async () => {
    const peerCounts: number[] = []
    const server = createChannelServer({
      authenticate: () => true,
      onPeerChange: peers => peerCounts.push(peers.length),
    })
    const memory = createInMemoryChannel(server)
    const client = createClient(memory, { name: 'airi-host', token: 'any-token' })

    await client.connect()
    await client.waitForAuthentication()
    expect(server.getPeers()).toHaveLength(1)

    client.close()

    expect(server.getPeers()).toHaveLength(0)
    expect(peerCounts.at(-1)).toBe(0)
  })
})
