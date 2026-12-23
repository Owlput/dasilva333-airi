/**
 * Plan §10.4 E2E-3 — the live-hub bridge providers suite.
 *
 * The twin of `bridge.test.ts` with the fakes removed: a REAL server-runtime
 * hub bound to 127.0.0.1:0 (ephemeral — the live-6121 debt this discharges),
 * REAL `@proj-airi/server-sdk` clients on REAL sockets running the production
 * announce path (`data.manifest`), the production hub→platform adapter
 * (`createHubBridge`), and the §6.3 destination speaking `providers.v1.*` over
 * the live session.
 *
 * The destination hook mirrors `renderer/libs/plugin-host/providers.ts`
 * (`onHandoffBridge` → `installBridgeProviders`, close-on-disable) — that file
 * lives in the web tsconfig project and cannot be imported from here; the
 * mirror keeps this suite honest about the shipped wiring shape.
 */

import type { AnnounceV1, SdkHook, SessionView } from '@proj-airi/plugin-sdk/plugin-host'
import type { HubPeerConn, RouteMiddleware } from '@proj-airi/server-runtime'
import type { Server } from '@proj-airi/server-runtime/server'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LogLevelString } from '@guiiai/logg'
import { createProviderPluginRegistry } from '@proj-airi/inference-sdk/provider-plugin'
import { installBridgeProviders } from '@proj-airi/inference-sdk/provider-plugin-bridge'
import { createPlatform, validateAnnounceGrammar } from '@proj-airi/plugin-sdk/plugin-host'
import { createServer } from '@proj-airi/server-runtime/server'
import { Client } from '@proj-airi/server-sdk'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createHubBridge } from './bridge'

const AUTH_TOKEN = 'e2e3-live-token'

interface PeerRpcBehavior {
  list?: () => unknown
  listModels?: (msg: Record<string, unknown>) => unknown
  invoke?: (msg: Record<string, unknown>, reply: (m: Record<string, unknown>) => void) => void
}

interface LivePeer {
  client: Client
  sent: Array<Record<string, unknown>>
  /** `plugin:announce:ok` / `plugin:announce:fail` payloads, in arrival order. */
  verdicts: Array<Record<string, unknown>>
  close: () => void
}

let hub: Server
let hubPort = 0
/** One hub side per test: fresh platform, adapter, registry — no cross-talk. */
interface Scenario {
  platform: ReturnType<typeof createPlatform>
  handedOff: Array<{ address: string, session: SessionView }>
  registry: ReturnType<typeof createProviderPluginRegistry<{ id: string, [key: string]: any }>>
  detach: () => void
}
let scenario: Scenario | undefined
const openPeers: LivePeer[] = []

const middlewares: RouteMiddleware[] = []
let peerOpenListeners: Array<(conn: HubPeerConn) => void> = []
/** The real hub-side connections, newest last — what `bridgeDeliveryAllowed` is keyed by. */
const liveConns: HubPeerConn[] = []
const closedConns = new Set<string>()

beforeAll(async () => {
  hub = createServer({
    port: 0,
    hostname: '127.0.0.1',
    auth: { token: AUTH_TOKEN },
    logger: {
      app: { level: LogLevelString.Error },
      websocket: { level: LogLevelString.Error },
    },
    connections: {
      onOpen: (conn) => {
        liveConns.push(conn)
        conn.onClose(() => closedConns.add(conn.id))
        peerOpenListeners.forEach(listener => listener(conn))
      },
    },
    // The array is read when start() runs setupApp, so scenarios may register
    // gates between tests.
    routing: { middleware: middlewares },
  })
  await hub.start()
  hubPort = hub.getPort() ?? 0
  expect(hubPort).toBeGreaterThan(0)
})

afterEach(async () => {
  for (const peer of openPeers.splice(0)) {
    peer.close()
  }
  // Let the hub's close dispatch reach every listener before the next test.
  await until(() => liveConns.length > 0 && closedConns.size === liveConns.length, 6_000).catch(() => {})
  scenario?.detach()
  scenario = undefined
  liveConns.length = 0
  closedConns.clear()
})

afterAll(async () => {
  await hub?.stop()
})

/**
 * Production wiring, per test: platform with the mirrored §6.3 hook, plus the
 * hub bridge adapter fed by the live channel seams.
 */
async function createScenario(): Promise<Scenario> {
  const platform = createPlatform()
  const handedOff: Scenario['handedOff'] = []
  const installedRpcs = new Map<string, { close: () => void }>()
  const registry = createProviderPluginRegistry<{ id: string, [key: string]: any }>({
    session: {
      sessionId: () => undefined,
    },
  })

  const hook: SdkHook = {
    onHandoffBridge: async (session: unknown, info) => {
      const view = session as SessionView
      installedRpcs.get(info.address)?.close()
      const attempt = {
        close: () => {},
      }
      installedRpcs.set(info.address, attempt)
      try {
        const installed = await installBridgeProviders({
          session: view,
          address: info.address,
          host: registry.host,
          rpcOptions: { requestTimeoutMs: 5_000 },
          isActive: () => installedRpcs.get(info.address) === attempt,
        })
        if (installedRpcs.get(info.address) !== attempt) {
          installed.rpc.close()
          return
        }
        installedRpcs.set(info.address, installed.rpc)
        handedOff.push({ address: info.address, session: view })
      }
      catch (error) {
        if (installedRpcs.get(info.address) === attempt) {
          installedRpcs.delete(info.address)
        }
        throw error
      }
    },
    onDisable: (info) => {
      installedRpcs.get(info.address)?.close()
      installedRpcs.delete(info.address)
      registry.removeByOwner(info.address)
    },
  }
  await platform.registerSdkHook('providers', hook)

  const bridge = createHubBridge(platform, {
    onPeerConnection: (callback) => {
      peerOpenListeners.push(callback)
      return () => {
        peerOpenListeners = peerOpenListeners.filter(listener => listener !== callback)
      }
    },
    addRoutingMiddleware: middleware => () => {
      const index = middlewares.indexOf(middleware)
      if (index !== -1) {
        middlewares.splice(index, 1)
      }
    },
  })
  scenario = {
    platform,
    handedOff,
    registry,
    detach: () => bridge.detach(),
  }
  return scenario
}

function announceManifest(over: Partial<AnnounceV1> = {}): AnnounceV1 {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    id: 'ai.moeru.e2e3-companion',
    name: 'e2e3-companion',
    version: '1.0.0',
    sdkKeys: ['providers'],
    ...over,
  }
}

/** Poll a predicate on live sockets without fake timers. */
async function until(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('condition not met in time')
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * A real companion: server-sdk Client over a live WebSocket, announcing a
 * manifest (when given; `null` = the legacy manifest-less announce), answering
 * `providers.v1.*` with the fixture service.
 */
async function connectPeer({ manifest = announceManifest(), behavior = {} }: {
  manifest?: AnnounceV1 | null
  behavior?: PeerRpcBehavior
} = {}): Promise<LivePeer> {
  const rpc: Required<PeerRpcBehavior> = {
    list: () => ({
      apiVersion: 1,
      providers: [
        {
          id: 'peer-openrouter',
          name: 'Peer OpenRouter',
          tasks: ['chat-completion'],
          fields: {
            apiKey: { control: 'password', labelKey: 'peer.apiKey' },
          },
          models: 'listable',
        },
      ],
    }),
    listModels: () => [
      { id: 'gpt-4o-mini' },
      { id: 'deepseek-v3' },
    ],
    invoke: (msg, reply) => reply({
      kind: 'result',
      data: { echo: msg.input },
    }),
    ...behavior,
  }
  const sent: LivePeer['sent'] = []
  const verdicts: LivePeer['verdicts'] = []
  const client = new Client({
    url: `ws://127.0.0.1:${hubPort}/ws`,
    name: `e2e3:${manifest?.id ?? 'legacy'}`,
    token: AUTH_TOKEN,
    manifest: manifest ?? undefined, // null = carry no manifest at all (legacy fork, §10.4)
    autoConnect: false,
    autoReconnect: false,
  })
  const peer: LivePeer = {
    client,
    sent,
    verdicts,
    close: () => {
      try {
        client.close()
      }
      catch {
        // already gone
      }
    },
  }

  client.onEvent('plugin:announce:ok', (event) => {
    const data: unknown = event.data
    verdicts.push(data as Record<string, unknown>)
  })
  client.onEvent('plugin:announce:fail', (event) => {
    const data: unknown = event.data
    verdicts.push(data as Record<string, unknown>)
  })
  client.onEvent('plugin:sdk', (event) => {
    const data = event.data as { key: string, msg: Record<string, unknown> }
    if (data.key !== 'providers') {
      return
    }
    const msg = data.msg
    sent.push(msg)
    const callId = msg.callId as number | undefined
    const reply = (frame: Record<string, unknown>) => {
      client.send({
        type: 'plugin:sdk',
        data: {
          key: 'providers',
          msg: { ...frame, callId },
        },
      } as any)
    }
    if (msg.op === 'list') {
      reply({
        kind: 'result',
        data: rpc.list(),
      })
    }
    if (msg.op === 'listModels') {
      reply({
        kind: 'result',
        data: rpc.listModels(msg),
      })
    }
    if (msg.op === 'invoke') {
      rpc.invoke(msg, reply)
    }
  })

  await client.connect()
  openPeers.push(peer)
  return peer
}

function bridgeRecords() {
  return scenario!.platform.view().filter(record => record.category === 'bridge')
}

describe('live hub bridge providers (plan E2E-3, §10.4)', () => {
  it('real hub on an ephemeral port: manifest announce records, answers ok, and hands off RPC on enable', async () => {
    const s = await createScenario()
    const peer = await connectPeer()

    await until(() => bridgeRecords().some(record => record.address === 'ai.moeru.e2e3-companion' && record.state === 'connected'))
    // Disabled by default (§9.2 step 3) — and the peer learns its verdict.
    await until(() => peer.verdicts.length === 1)
    expect(peer.verdicts[0]).toEqual({ unfulfilled: [] })

    await s.platform.enable('ai.moeru.e2e3-companion')
    await until(() => s.handedOff.length === 1)

    // providers.v1 round-trips over the LIVE socket:
    const entry = s.registry.providers()[0]
    expect(entry.remote).toBe(true)
    const client = entry.createProvider({ apiKey: 'sk-live' })
    await expect(client.listModels()).resolves.toEqual([
      { id: 'gpt-4o-mini' },
      { id: 'deepseek-v3' },
    ])
    await expect(client.invoke('chat-completion', { prompt: 'ping' })).resolves.toEqual({
      echo: { prompt: 'ping' },
    })
    // D3: the credential travelled inside exactly that call's envelope.
    expect(peer.sent.find(msg => msg.op === 'invoke')?.config).toEqual({ apiKey: 'sk-live' })
  }, 20_000)

  it('disable mid-stream cuts delivery on the live session and re-enable resumes it (§7.2 true-path)', async () => {
    const s = await createScenario()
    let peerInvokes = 0
    await connectPeer({
      behavior: {
        invoke: (msg, reply) => {
          peerInvokes += 1
          // First call streams a chunk then hangs mid-stream: disable lands first.
          if (peerInvokes === 1) {
            reply({ kind: 'chunk', data: 'part-1' })
            return
          }
          reply({
            kind: 'result',
            data: { echo: msg.input },
          })
        },
      },
    })

    await until(() => bridgeRecords().some(record => record.address === 'ai.moeru.e2e3-companion'))
    await s.platform.enable('ai.moeru.e2e3-companion')
    await until(() => s.handedOff.length === 1)

    const conn = liveConns[liveConns.length - 1]
    // The gate's TRUE path (§10.4): an enabled bridge relays; only an explicit
    // false verdict drops.
    expect(s.platform.bridgeDeliveryAllowed(conn.id)).toBe(true)

    const chunks: unknown[] = []
    const inFlight = s.registry.providers()[0]
      .createProvider({ apiKey: 'k' })
      .invokeStream('chat-completion', { prompt: 'slow' }, (chunk: unknown) => chunks.push(chunk))
    await until(() => chunks.length === 1)

    await s.platform.disable('ai.moeru.e2e3-companion')
    expect(s.platform.bridgeDeliveryAllowed(conn.id)).toBe(false)

    // Mid-stream calls reject OBSERVED (close-on-disable is the hook's contract), not hang.
    await expect(inFlight).rejects.toThrow(/closed|blocked/)
    // The socket itself survives a disable (§7.2): delivery cut, link kept.
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(closedConns.has(conn.id)).toBe(false)

    // Re-enable re-hand-offs the SAME live session; RPC answers again.
    await s.platform.enable('ai.moeru.e2e3-companion')
    await until(() => s.handedOff.length === 2)
    await expect(s.registry.providers()[0].createProvider({ apiKey: 'k' }).invoke('chat-completion', { prompt: 'again' })).resolves.toEqual({
      echo: { prompt: 'again' },
    })
  }, 20_000)

  it('a late-join squat on the same id is refused while the incumbent keeps serving (§4.5)', async () => {
    const s = await createScenario()
    await connectPeer() // incumbent
    await until(() => bridgeRecords().some(record => record.address === 'ai.moeru.e2e3-companion'))
    await s.platform.enable('ai.moeru.e2e3-companion')
    await until(() => s.handedOff.length === 1)

    const squatter = await connectPeer({
      manifest: announceManifest({ name: 'squatter' }),
      behavior: {
        list: () => { throw new Error('squatter must never be handed off') },
      },
    })
    await until(() => squatter.verdicts.length === 1)

    expect(squatter.verdicts[0].status).toBe('late-join')
    expect(bridgeRecords().filter(record => record.address === 'ai.moeru.e2e3-companion')).toHaveLength(1)
    // The incumbent is untouched: same live session still answers.
    await expect(s.registry.providers()[0].createProvider({}).invoke('chat-completion', { prompt: 'still-me' })).resolves.toEqual({
      echo: { prompt: 'still-me' },
    })
    expect(s.handedOff).toHaveLength(1)
  }, 20_000)

  it('a manifest-less announce stays invisible: the legacy fork holds on live sockets (§10.4)', async () => {
    const s = await createScenario()
    const peer = await connectPeer({ manifest: null })

    // The legacy client is fully functional on the hub (authenticated,
    // announced transport-style) yet the platform never learns it exists.
    await until(() => (peer.client as any).connected === true)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(bridgeRecords()).toHaveLength(0)
    expect(peer.verdicts).toHaveLength(0)
    const conn = liveConns[liveConns.length - 1]
    expect(s.platform.bridgeDeliveryAllowed(conn.id)).toBeNull()
  }, 20_000)

  it('the four migrated companion manifests pass the hub announce grammar (§6.3, no entrypoints)', () => {
    // The announce grammar is the manifest grammar MINUS entrypoints (§9.2 step
    // 2): a bridge carries identity, never module bytes. These JSON files ship
    // without entrypoints precisely so they announce cleanly.
    const companions = [
      'airi-plugin-web-extension',
      'airi-plugin-claude-code',
      'airi-plugin-bilibili-laplace',
      'airi-plugin-homeassistant',
    ]
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..', '..', 'plugins')
    for (const dir of companions) {
      const manifest = JSON.parse(readFileSync(join(root, dir, 'airi_plugin_manifest.json'), 'utf-8'))
      // No entrypoints key: these companions announce (bridge), never load bytes.
      expect(manifest.entrypoints, dir).toBeUndefined()
      const validation = validateAnnounceGrammar(manifest)
      expect(validation.status, `${dir}: ${validation.reasons.join('; ')}`).toBe('ok')
    }
  })
})
