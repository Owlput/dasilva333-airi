import type { ChatProvider, ChatRequest } from '@proj-airi/inference-sdk'
import type { GraphSpec, MediaAsset, MediaHost } from '@proj-airi/multimodal-sdk'
import type { CommunicationGrant, PlatformEnumeration, PlatformHost, PlatformInstance, SdkDefinition, SdkRuntime } from '@proj-airi/platform'
import type { SdkHook } from '@proj-airi/plugin-sdk/plugin-host'
import type { StorageHandle } from '@proj-airi/storage-sdk'
import type { WorkerClient, WorkerRuntime } from '@proj-airi/worker-sdk'
import type { InMemoryTransport } from '@proj-airi/worker-sdk/transport/in-memory'

import { DEFAULT_PROVIDER_PROFILE_ID, INFERENCE_PROVIDER_CONTRACT_VERSION, settleChat } from '@proj-airi/inference-sdk'
import { createMediaHost } from '@proj-airi/multimodal-sdk'
import { createMessagePortPlatformTransport, createPlatformInstance } from '@proj-airi/platform'
import { bundledManifest, createBundledSource, createPlatform as createPluginHost, RegistryState, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { createServer } from '@proj-airi/server-runtime/server'
import { Client } from '@proj-airi/server-sdk'
import { createInProcessHost, STUB_DEMO_MODEL, STUB_DRIVER_ID } from '@proj-airi/stage-renderer-sdk/testing'
import { createStorageHost } from '@proj-airi/storage-sdk'
import { createMemoryBackend } from '@proj-airi/storage-sdk/testing'
import { createWorkerClient, defineWorkerContract, serveWorker, unaryOp } from '@proj-airi/worker-sdk'
import { createInMemoryTransport } from '@proj-airi/worker-sdk/transport/in-memory'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const PLATFORM_ID = 'platform-sdk-e2e'
const HOST_ID = 'sdk-host'
const CALLER_ID = 'sdk-caller'

const STORAGE_ID = '@proj-airi/storage-sdk'
const WORKER_ID = '@proj-airi/worker-sdk'
const INFERENCE_ID = '@proj-airi/inference-sdk'
const STAGE_RENDERER_ID = '@proj-airi/stage-renderer-sdk'
const MULTIMODAL_ID = '@proj-airi/multimodal-sdk'
const PLUGIN_ID = '@proj-airi/plugin-sdk'
const SERVER_ID = '@proj-airi/server-sdk'
const SDK_IDS = [
  STORAGE_ID,
  WORKER_ID,
  INFERENCE_ID,
  STAGE_RENDERER_ID,
  MULTIMODAL_ID,
  PLUGIN_ID,
  SERVER_ID,
] as const

const PLUGIN_ADDRESS = 'platform-e2e-plugin'
const PLUGIN_SDK_KEY = 'platform-e2e'
const STORAGE_KEY = 'platform-e2e/greeting'
const STORAGE_HANDLE_ID = 'storage-handle'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function encodeJson(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

function decodeObject(message: Uint8Array): Record<string, unknown> {
  const value: unknown = JSON.parse(decoder.decode(message))
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object from the platform message.')
  return value as Record<string, unknown>
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline)
      throw new Error(`Timed out waiting for ${description}.`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

const notesContract = defineWorkerContract({
  kind: 'platform-e2e-notes',
  ops: {
    append: unaryOp<{ text: string }, { count: number, texts: string[] }>(),
  },
})

function createNotesRuntime(): WorkerRuntime<typeof notesContract> {
  const texts: string[] = []
  return {
    contract: notesContract,
    ops: {
      append({ text }) {
        texts.push(text)
        return {
          count: texts.length,
          texts: [...texts],
        }
      },
    },
  }
}

async function createSdkE2EFixture() {
  const storageHost = createStorageHost({
    backends: {
      memory: createMemoryBackend(),
    },
  })
  const namespace = await storageHost.createNamespace({ backend: 'memory' })
  const storageHandles: StorageHandle[] = []
  const workerSessions: Array<{
    readonly client: WorkerClient<typeof notesContract>
    readonly transport: InMemoryTransport
  }> = []
  const inferenceProbe = { invocations: 0, terminated: 0 }
  const stageProbe = { started: 0, closed: 0 }
  const multimodalProbe = { runs: 0 }
  const pluginProbe = {
    handoffs: [] as string[],
    disabled: 0,
    stateAfterLoad: null as string | null,
    sdkStatusAfterLoad: null as string | null,
  }
  const serverProbe = {
    clientsCreated: 0,
    authenticatedSignals: 0,
    connectionsOpened: 0,
    connectionsClosed: 0,
    receivedTexts: [] as string[],
  }

  const serverToken = `platform-e2e-${globalThis.crypto.randomUUID()}`
  const hub = createServer({
    port: 0,
    hostname: '127.0.0.1',
    auth: { token: serverToken },
    connections: {
      onOpen(connection) {
        serverProbe.connectionsOpened += 1
        connection.onClose(() => {
          serverProbe.connectionsClosed += 1
        })
        connection.onMessage((event) => {
          if (event.type !== 'input:text')
            return
          const data = event.data as { text?: unknown }
          if (typeof data.text === 'string')
            serverProbe.receivedTexts.push(data.text)
        })
      },
    },
  })
  await hub.start()
  const port = hub.getPort()
  if (!port) {
    await hub.stop()
    throw new Error('The real server-runtime hub did not bind an ephemeral port.')
  }

  function createScriptedChatProvider(): ChatProvider {
    let terminated = false
    return {
      manifest: {
        id: 'platform-e2e-scripted',
        kind: 'generate',
        name: 'Platform e2e scripted chat provider',
        providerVersion: '0.0.0',
        contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
        reads: ['text'],
        writes: 'chat',
        shape: 'streaming',
        residency: 'perCall',
        determinism: 'sampled',
        statefulness: 'stateless',
        requirements: {},
      },
      terminate() {
        if (terminated)
          return
        terminated = true
        inferenceProbe.terminated += 1
      },
      async* invoke(request, options) {
        inferenceProbe.invocations += 1
        if (options?.signal?.aborted)
          throw new Error('The scripted chat provider was aborted before it started.')
        const content = request.messages.at(-1)?.content
        const text = typeof content === 'string'
          ? content
          : ''
        yield {
          value: { type: 'text-delta', text: 'echo:' },
          done: false,
        }
        yield {
          value: { type: 'text-delta', text },
          done: false,
        }
        yield {
          value: { type: 'finish' },
          done: true,
        }
      },
    }
  }

  const storageDefinition: SdkDefinition = {
    identity: STORAGE_ID,
    declaration: {
      package: STORAGE_ID,
      surface: 'storage-host',
      operations: ['write', 'read'],
    },
    start({ capabilities }) {
      const handle = capabilities[0] as StorageHandle | undefined
      if (!handle)
        throw new Error('The storage SDK needs a host-issued StorageHandle.')
      return {
        async receive(message) {
          const request = decodeObject(message)
          if (request.op === 'write') {
            if (typeof request.key !== 'string' || !Array.isArray(request.bytes))
              throw new TypeError('A storage write needs a string key and a byte array.')
            const result = await handle.commit({
              puts: [
                {
                  key: request.key,
                  value: Uint8Array.from(request.bytes as number[]),
                },
              ],
            })
            return encodeJson(result)
          }
          if (request.op === 'read') {
            if (typeof request.key !== 'string')
              throw new TypeError('A storage read needs a string key.')
            const result = await handle.read(request.key)
            if (result.outcome === 'found') {
              return encodeJson({
                outcome: 'found',
                bytes: Array.from(result.value),
                revision: result.revision,
              })
            }
            return encodeJson(result)
          }
          throw new Error(`Unsupported storage operation ${String(request.op)}.`)
        },
      }
    },
  }

  const workerDefinition: SdkDefinition = {
    identity: WORKER_ID,
    declaration: {
      package: WORKER_ID,
      surface: 'worker-client',
      transport: 'in-memory',
      operations: ['append'],
    },
    async start({ capabilities }) {
      const session = capabilities[0] as {
        client: WorkerClient<typeof notesContract>
        transport: InMemoryTransport
      } | undefined
      if (!session)
        throw new Error('The worker SDK needs a host-supplied worker client.')
      await session.client.ready()
      return {
        async receive(message) {
          const request = decodeObject(message)
          if (request.op !== 'append' || typeof request.text !== 'string')
            throw new Error('A worker message needs the unary append operation and text.')
          return encodeJson(await session.client.append({ text: request.text }))
        },
        stop() {
          session.client.terminate()
        },
      }
    },
  }

  const inferenceDefinition: SdkDefinition = {
    identity: INFERENCE_ID,
    declaration: {
      package: INFERENCE_ID,
      surface: 'chat-provider',
      provider: 'platform-e2e-scripted',
      fixture: true,
      operations: ['invokeChat'],
    },
    start({ capabilities }) {
      const provider = capabilities[0] as ChatProvider | undefined
      if (!provider)
        throw new Error('The inference SDK needs a host-supplied chat provider.')
      const abort = new AbortController()
      return {
        async receive(message) {
          const request = decodeObject(message)
          if (request.op !== 'invokeChat')
            throw new Error('The inference adapter accepts only invokeChat.')
          const input = request.input as ChatRequest
          const turn = await settleChat(provider.invoke(input, {
            profileId: DEFAULT_PROVIDER_PROFILE_ID,
            signal: abort.signal,
          }))
          return encodeJson(turn)
        },
        stop() {
          abort.abort()
          provider.terminate?.()
        },
      }
    },
  }

  const stageRendererDefinition: SdkDefinition = {
    identity: STAGE_RENDERER_ID,
    declaration: {
      package: STAGE_RENDERER_ID,
      surface: 'in-process-host',
      driver: STUB_DRIVER_ID,
      fixture: 'stub-demo',
      operations: ['pullRows'],
    },
    async start() {
      const host = await createInProcessHost()
      try {
        const window = await host.openWindow('platform-sdk-e2e')
        stageProbe.started += 1
        let stopped = false
        return {
          async receive(message) {
            const request = decodeObject(message)
            if (request.op !== 'pullRows')
              throw new Error('The stage-renderer adapter accepts only pullRows.')
            const result = await window.adapter.pullRows(STUB_DRIVER_ID)
            if (!result.ok)
              throw new Error(`${result.error.code}: ${result.error.message}`)
            return encodeJson({
              rows: result.value,
              cached: host.cachedRows().length,
            })
          },
          async stop() {
            if (stopped)
              return
            stopped = true
            await window.close()
            await host.close()
            stageProbe.closed += 1
          },
        }
      }
      catch (error) {
        await host.close()
        throw error
      }
    },
  }

  const multimodalDefinition: SdkDefinition = {
    identity: MULTIMODAL_ID,
    declaration: {
      package: MULTIMODAL_ID,
      surface: 'media-host',
      operations: ['runAudioAsset'],
    },
    start({ capabilities }) {
      const mediaHost = capabilities[0] as MediaHost | undefined
      if (!mediaHost)
        throw new TypeError('The multimodal SDK needs a host-supplied media host.')
      return {
        async receive(message) {
          const request = decodeObject(message)
          if (request.op !== 'runAudioAsset')
            throw new Error('The multimodal adapter accepts only runAudioAsset.')
          const asset = mediaHost.registerAsset({
            kind: 'audio',
            bytes: new Blob([
              new Uint8Array(20),
            ], { type: 'audio/wav' }),
            mediaType: 'audio/wav',
            info: {
              sampleRate: 48000,
              channels: 1,
              durationMs: 500,
              format: 'wav',
            },
            coverage: [
              { startMs: 0, endMs: 500 },
            ],
            derivation: { operation: 'import' },
          })
          const graph: GraphSpec = {
            nodes: [
              {
                id: 'input',
                type: 'source.input',
                config: {
                  accepts: {
                    evidence: ['audio'],
                    timing: 'recorded',
                    limits: { maxDurationMs: 500 },
                  },
                },
              },
            ],
            edges: [],
            outputs: [
              {
                name: 'source',
                from: { node: 'input', port: 'out' },
              },
            ],
          }
          const run = mediaHost.startGraph(graph, {
            sources: { input: asset.id },
          })
          const result = await run.result<MediaAsset>('source')
          const outcome = await run.outcome
          multimodalProbe.runs += 1
          return encodeJson({
            assetId: result.id,
            matches: result.id === asset.id,
            outcome: outcome.status,
          })
        },
      }
    },
  }

  const pluginDefinition: SdkDefinition = {
    identity: PLUGIN_ID,
    declaration: {
      package: PLUGIN_ID,
      surface: 'plugin-host',
      source: 'bundled-in-process',
      fixture: true,
      operations: ['format'],
    },
    async start() {
      const pluginHost = createPluginHost()
      let liveNamespace: { format?: (text: string) => string } | null = null
      const hook: SdkHook = {
        onHandoffInProcess(namespace, info) {
          pluginProbe.handoffs.push(info.address)
          liveNamespace = namespace as typeof liveNamespace
          return namespace
        },
        onDisable() {
          pluginProbe.disabled += 1
          liveNamespace = null
        },
      }
      try {
        pluginHost.addSource(createBundledSource('platform-sdk-e2e-source', [
          {
            manifest: bundledManifest({
              id: PLUGIN_ADDRESS,
              name: PLUGIN_ADDRESS,
              sdkKeys: [PLUGIN_SDK_KEY],
              entrypoints: { node: 'platform-e2e-entry.mjs' },
            }),
            load: async () => ({
              format: (text: string) => `plugin:${text}`,
            }),
          },
        ]))
        const registration = await pluginHost.registerSdkHook(PLUGIN_SDK_KEY, hook)
        if (!registration.ok)
          throw new Error('The plugin host refused to register its test SDK hook.')
        await pluginHost.start()
        await pluginHost.load(PLUGIN_ADDRESS)
        const record = pluginHost.view().find(entry => entry.address === PLUGIN_ADDRESS)
        pluginProbe.stateAfterLoad = record?.state ?? null
        pluginProbe.sdkStatusAfterLoad = record?.sdkStatuses[PLUGIN_SDK_KEY] ?? null
      }
      catch (error) {
        pluginHost.unregisterSdkHook(PLUGIN_SDK_KEY, hook)
        throw error
      }

      return {
        receive(message) {
          const request = decodeObject(message)
          if (request.op !== 'format' || typeof request.text !== 'string')
            throw new Error('A plugin-host message needs the format operation and text.')
          if (!liveNamespace?.format)
            throw new Error('The plugin host has no live namespace to hand off.')
          return encodeJson({
            text: liveNamespace.format(request.text),
          })
        },
        async stop() {
          await pluginHost.disable(PLUGIN_ADDRESS)
          pluginHost.unregisterSdkHook(PLUGIN_SDK_KEY, hook)
        },
      }
    },
  }

  const serverDefinition: SdkDefinition = {
    identity: SERVER_ID,
    declaration: {
      package: SERVER_ID,
      surface: 'websocket-client',
      transport: 'ephemeral-hub',
      operations: ['send'],
    },
    async start({ capabilities }) {
      const connection = capabilities[0] as { url: string, token: string } | undefined
      if (!connection)
        throw new Error('The server SDK needs a host-supplied connection credential.')
      const client = new Client({
        url: connection.url,
        token: connection.token,
        name: 'platform-sdk-e2e',
        autoConnect: false,
        autoReconnect: false,
      })
      serverProbe.clientsCreated += 1
      client.onEvent('module:authenticated', (event) => {
        if (event.data.authenticated)
          serverProbe.authenticatedSignals += 1
      })
      try {
        await client.connect()
        await waitFor(() => serverProbe.authenticatedSignals > 0, 'the server SDK to authenticate')
      }
      catch (error) {
        client.close()
        throw error
      }
      return {
        receive(message) {
          const request = decodeObject(message)
          if (request.op !== 'send' || typeof request.text !== 'string')
            throw new Error('A server SDK message needs the send operation and text.')
          client.send({
            type: 'input:text',
            data: { text: request.text },
          })
          return encodeJson({ sent: true })
        },
        stop() {
          client.close()
        },
      }
    },
  }

  const host: PlatformHost = {
    supply(request) {
      switch (request.sdkIdentity) {
        case STORAGE_ID: {
          const handle = storageHost.issueHandle(namespace.id, ['read', 'change'])
          storageHandles.push(handle)
          return [
            {
              id: STORAGE_HANDLE_ID,
              value: handle,
              revoke: () => {
                storageHost.revokeHandle(handle)
              },
            },
          ]
        }
        case WORKER_ID: {
          const transport = createInMemoryTransport(connection => serveWorker(createNotesRuntime(), connection))
          const client = createWorkerClient({ contract: notesContract, transport })
          workerSessions.push({ client, transport })
          return [
            {
              id: 'worker-client',
              value: { client, transport },
              revoke: () => {
                client.terminate()
              },
            },
          ]
        }
        case INFERENCE_ID: {
          const provider = createScriptedChatProvider()
          return [
            {
              id: 'chat-provider',
              value: provider,
              revoke: () => {
                provider.terminate?.()
              },
            },
          ]
        }
        case MULTIMODAL_ID:
          return [
            {
              id: 'media-host',
              value: createMediaHost({ id: 'platform-sdk-e2e' }),
              revoke: () => {},
            },
          ]
        case SERVER_ID:
          return [
            {
              id: 'server-connection',
              value: {
                url: `ws://127.0.0.1:${port}/ws`,
                token: serverToken,
              },
              revoke: () => {},
            },
          ]
        default:
          return []
      }
    },
  }

  let disposed = false
  return {
    host,
    definitions: [
      storageDefinition,
      workerDefinition,
      inferenceDefinition,
      stageRendererDefinition,
      multimodalDefinition,
      pluginDefinition,
      serverDefinition,
    ],
    namespaceId: namespace.id,
    storageHost,
    storageHandles,
    workerSessions,
    inferenceProbe,
    stageProbe,
    multimodalProbe,
    pluginProbe,
    serverProbe,
    async dispose() {
      if (disposed)
        return
      disposed = true
      await hub.stop()
    },
  }
}

let fixture: Awaited<ReturnType<typeof createSdkE2EFixture>>
let host: PlatformInstance
let caller: PlatformInstance
let channel: MessageChannel
let view: PlatformEnumeration

beforeAll(async () => {
  fixture = await createSdkE2EFixture()
  channel = new MessageChannel()
  host = createPlatformInstance({
    platformId: PLATFORM_ID,
    instanceId: HOST_ID,
    role: 'master',
    host: fixture.host,
    sdks: fixture.definitions,
    transport: createMessagePortPlatformTransport({
      peers: [
        { instanceId: CALLER_ID, port: channel.port1 },
      ],
      requestTimeoutMs: 10_000,
    }),
  })
  caller = createPlatformInstance({
    platformId: PLATFORM_ID,
    instanceId: CALLER_ID,
    role: 'slave',
    transport: createMessagePortPlatformTransport({
      peers: [
        { instanceId: HOST_ID, port: channel.port2 },
      ],
      requestTimeoutMs: 10_000,
    }),
  })

  try {
    await host.start()
    await caller.start()
    view = await caller.enumerate()
  }
  catch (error) {
    await caller?.stop().catch(() => {})
    await host?.stop().catch(() => {})
    await fixture.dispose()
    throw error
  }
})

afterAll(async () => {
  await caller?.stop()
  await host?.stop()
  await fixture?.dispose()
})

async function requestGrant(sdkIdentity: string): Promise<CommunicationGrant> {
  const result = await caller.requestCommunication({
    platformInstanceId: HOST_ID,
    sdkIdentity,
  })
  if (result.outcome !== 'granted')
    throw new Error(`The platform refused a grant for ${sdkIdentity}: ${result.outcome} (${result.reason})`)
  return result.grant
}

async function exchangeJson(grant: CommunicationGrant, payload: unknown): Promise<unknown> {
  const reply = await grant.exchange(encodeJson(payload))
  if (reply.outcome !== 'message')
    throw new Error(`Expected SDK reply bytes through the grant, got ${reply.outcome}: ${reply.reason}`)
  const replyValue: unknown = JSON.parse(decoder.decode(reply.message))
  return replyValue
}

type Placement = 'local' | 'remote'

interface CooperationRoute {
  target: string
  placement: Placement
}

interface CooperationPort {
  callLocal: (sdkIdentity: string, request: unknown) => Promise<Uint8Array>
  setRoute: (sdkIdentity: string, route: CooperationRoute) => void
  clearRoutes: () => void
  clearGrants: () => Promise<void>
  grantStats: { requests: number, reuses: number }
  wrap: (identity: string, runtime: SdkRuntime) => SdkRuntime
}

function createCooperationPort(options: {
  remoteInstanceId: string
  getInstance: () => PlatformInstance | undefined
}): CooperationPort {
  const peers = new Map<string, (message: Uint8Array) => Uint8Array | Promise<Uint8Array>>()
  const routes = new Map<string, CooperationRoute>()
  const grants = new Map<string, CommunicationGrant>()
  const grantStats = { requests: 0, reuses: 0 }

  async function callLocal(identity: string, request: unknown): Promise<Uint8Array> {
    const receive = peers.get(identity)
    if (!receive)
      throw new Error(`No local ${identity} SDK peer is active in this platform instance.`)
    return receive(encodeJson(request))
  }

  async function requestGrant(identity: string): Promise<CommunicationGrant> {
    const instance = options.getInstance()
    if (!instance)
      throw new Error('The platform instance is not available for a remote SDK cooperation call.')
    const result = await instance.requestCommunication({
      platformInstanceId: options.remoteInstanceId,
      sdkIdentity: identity,
    })
    if (result.outcome !== 'granted')
      throw new Error(`The platform refused a cooperation grant for ${identity}: ${result.outcome} (${result.reason})`)
    grantStats.requests += 1
    grants.set(identity, result.grant)
    return result.grant
  }

  async function callRemoteBytes(identity: string, message: Uint8Array): Promise<Uint8Array> {
    let grant = grants.get(identity)
    if (grant)
      grantStats.reuses += 1
    else
      grant = await requestGrant(identity)

    let reply = await grant.exchange(message)
    if (reply.outcome === 'refused') {
      grants.delete(identity)
      grant = await requestGrant(identity)
      reply = await grant.exchange(message)
    }
    if (reply.outcome !== 'message') {
      if (reply.outcome !== 'failed')
        grants.delete(identity)
      throw new Error(`Expected cooperation reply bytes from ${identity}, got ${reply.outcome}: ${reply.reason}`)
    }
    return reply.message
  }

  async function clearGrants(): Promise<void> {
    const current = [
      ...grants.values(),
    ]
    grants.clear()
    await Promise.all(current.map(grant => grant.withdraw()))
  }

  async function routeMessage(route: CooperationRoute, message: Uint8Array): Promise<Uint8Array> {
    if (route.placement === 'remote')
      return callRemoteBytes(route.target, message)
    const receive = peers.get(route.target)
    if (!receive)
      throw new Error(`No local ${route.target} SDK peer is active in this platform instance.`)
    return receive(message)
  }

  function setRoute(identity: string, route: CooperationRoute) {
    routes.set(identity, route)
  }

  function clearRoutes() {
    routes.clear()
  }

  function wrap(identity: string, runtime: SdkRuntime): SdkRuntime {
    const wrapped: SdkRuntime = {
      async receive(message) {
        const route = routes.get(identity)
        if (route)
          return routeMessage(route, message)
        if (!runtime.receive)
          throw new TypeError(`The ${identity} SDK runtime has no receive path.`)
        return runtime.receive(message)
      },
      async stop() {
        peers.delete(identity)
        routes.delete(identity)
        await runtime.stop?.()
      },
    }
    peers.set(identity, wrapped.receive!)
    return wrapped
  }

  return {
    callLocal,
    setRoute,
    clearRoutes,
    clearGrants,
    grantStats,
    wrap,
  }
}

function withCooperation(definition: SdkDefinition, port: CooperationPort): SdkDefinition {
  return {
    identity: definition.identity,
    declaration: definition.declaration,
    async start(context) {
      return port.wrap(definition.identity, await definition.start(context))
    },
  }
}

function storageProbeKey(nonce: string): string {
  return `cooperation/${nonce}`
}

function createNativeRequest(sdkIdentity: string, nonce: string): unknown {
  switch (sdkIdentity) {
    case STORAGE_ID:
      return {
        op: 'write',
        key: storageProbeKey(nonce),
        bytes: Array.from(encoder.encode(nonce)),
      }
    case WORKER_ID:
      return { op: 'append', text: nonce }
    case INFERENCE_ID:
      return {
        op: 'invokeChat',
        input: {
          model: 'platform-e2e-scripted',
          messages: [
            { role: 'user', content: nonce },
          ],
        },
      }
    case STAGE_RENDERER_ID:
      return { op: 'pullRows' }
    case MULTIMODAL_ID:
      return { op: 'runAudioAsset' }
    case PLUGIN_ID:
      return { op: 'format', text: nonce }
    case SERVER_ID:
      return { op: 'send', text: nonce }
    default:
      throw new Error(`No cooperation probe exists for ${sdkIdentity}.`)
  }
}

async function verifyNativeReply(
  sdkIdentity: string,
  nonce: string,
  reply: unknown,
  targetFixture: Awaited<ReturnType<typeof createSdkE2EFixture>>,
): Promise<void> {
  switch (sdkIdentity) {
    case STORAGE_ID: {
      expect(reply).toMatchObject({ outcome: 'committed' })
      const revisions = (reply as { revisions?: Record<string, unknown> }).revisions
      expect(typeof revisions?.[storageProbeKey(nonce)]).toBe('string')
      break
    }
    case WORKER_ID: {
      const record = reply as { count?: unknown, texts?: unknown }
      expect(typeof record.count).toBe('number')
      expect(Array.isArray(record.texts)).toBe(true)
      if (!Array.isArray(record.texts))
        throw new Error('Expected the worker reply to include its texts.')
      expect(record.texts.includes(nonce)).toBe(true)
      break
    }
    case INFERENCE_ID:
      expect(reply).toEqual({ content: `echo:${nonce}`, reasoning: '', toolCalls: [] })
      break
    case STAGE_RENDERER_ID: {
      const record = reply as { cached?: unknown, rows?: unknown }
      expect(record.cached).toBe(1)
      expect(Array.isArray(record.rows)).toBe(true)
      expect(record.rows).toHaveLength(1)
      expect((record.rows as Array<Record<string, unknown>>)[0]).toMatchObject({
        modelId: STUB_DEMO_MODEL.modelId,
        profileId: STUB_DEMO_MODEL.profileId,
      })
      break
    }
    case MULTIMODAL_ID:
      expect(reply).toMatchObject({ matches: true, outcome: 'completed' })
      expect(typeof (reply as { assetId?: unknown }).assetId).toBe('string')
      break
    case PLUGIN_ID:
      expect(reply).toEqual({ text: `plugin:${nonce}` })
      break
    case SERVER_ID:
      expect(reply).toEqual({ sent: true })
      await waitFor(
        () => targetFixture.serverProbe.receivedTexts.includes(nonce),
        'the target server hub to receive the delegated input:text',
      )
      break
    default:
      throw new Error(`No cooperation verifier exists for ${sdkIdentity}.`)
  }
}

function comparableNativeReply(sdkIdentity: string, nonce: string, reply: unknown): unknown {
  switch (sdkIdentity) {
    case STORAGE_ID: {
      const record = reply as { outcome?: unknown, revisions?: Record<string, unknown> }
      return {
        outcome: record.outcome,
        hasRevision: typeof record.revisions?.[storageProbeKey(nonce)] === 'string',
      }
    }
    case WORKER_ID: {
      const record = reply as { count?: unknown, texts?: unknown }
      return {
        countIsNumber: typeof record.count === 'number',
        containsNonce: Array.isArray(record.texts) && record.texts.includes(nonce),
      }
    }
    case INFERENCE_ID:
      return reply
    case STAGE_RENDERER_ID: {
      const rows = (reply as { rows?: Array<Record<string, unknown>> }).rows ?? []
      return rows.map(row => ({
        modelId: row.modelId,
        profileId: row.profileId,
      }))
    }
    case MULTIMODAL_ID: {
      const record = reply as { outcome?: unknown, matches?: unknown }
      return { outcome: record.outcome, matches: record.matches }
    }
    case PLUGIN_ID:
      return reply
    case SERVER_ID:
      return reply
    default:
      throw new Error(`No cooperation comparison exists for ${sdkIdentity}.`)
  }
}

describe('sDK packages through the RFC 0011 platform', () => {
  it('starts all seven SDK packages as platform-managed instances', () => {
    expect(view.complete).toBe(true)
    expect(view.reportingInstanceId).toBe(HOST_ID)
    expect(view.sdks.map(sdk => sdk.identity).sort()).toEqual([...SDK_IDS].sort())
    expect(view.sdks.every(sdk => sdk.state === 'Active' && sdk.declaration !== undefined)).toBe(true)
    expect(host.sdks.map(sdk => sdk.identity).sort()).toEqual([...SDK_IDS].sort())
    expect(caller.sdks).toEqual([])
    expect(host.platformState).toBe('Serving')
    expect(caller.platformState).toBe('Serving')
  })

  it('calls storage-sdk through a grant, proves backend state independently and withdraws its handle', async () => {
    const grant = await requestGrant(STORAGE_ID)
    const payload = [104, 105]
    await expect(exchangeJson(grant, {
      op: 'write',
      key: STORAGE_KEY,
      bytes: payload,
    })).resolves.toMatchObject({ outcome: 'committed' })

    await expect(exchangeJson(grant, { op: 'read', key: STORAGE_KEY })).resolves.toMatchObject({
      outcome: 'found',
      bytes: payload,
    })
    const independentReader = fixture.storageHost.issueHandle(fixture.namespaceId, ['read'])
    await expect(independentReader.read(STORAGE_KEY)).resolves.toMatchObject({
      outcome: 'found',
      value: new Uint8Array(payload),
    })

    await expect(host.withdrawHostCapability(STORAGE_ID, STORAGE_HANDLE_ID)).resolves.toEqual({
      outcome: 'withdrawn',
    })
    await expect(exchangeJson(grant, { op: 'read', key: STORAGE_KEY })).resolves.toEqual({ outcome: 'denied' })
    await expect(independentReader.read(STORAGE_KEY)).resolves.toMatchObject({
      outcome: 'found',
      value: new Uint8Array(payload),
    })
    expect(host.sdks.find(sdk => sdk.identity === STORAGE_ID)?.state).toBe('Active')
    fixture.storageHost.revokeHandle(independentReader)
  })

  it('runs worker-sdk stateful unary calls through a grant', async () => {
    const grant = await requestGrant(WORKER_ID)
    await expect(exchangeJson(grant, { op: 'append', text: 'alpha' })).resolves.toEqual({
      count: 1,
      texts: ['alpha'],
    })
    await expect(exchangeJson(grant, { op: 'append', text: 'beta' })).resolves.toEqual({
      count: 2,
      texts: ['alpha', 'beta'],
    })
    const session = fixture.workerSessions[0]
    expect(session?.transport.spawnCount).toBe(1)
    expect(session?.client.state).toBe('ready')
  })

  it('runs inference-sdk provider-contract chat invocation through a grant', async () => {
    const grant = await requestGrant(INFERENCE_ID)
    await expect(exchangeJson(grant, {
      op: 'invokeChat',
      input: {
        model: 'platform-e2e-scripted',
        messages: [
          { role: 'user', content: 'hello platform' },
        ],
      },
    })).resolves.toEqual({
      content: 'echo:hello platform',
      reasoning: '',
      toolCalls: [],
    })
    expect(fixture.inferenceProbe.invocations).toBe(1)
  })

  it('runs stage-renderer-sdk through its real in-process host and stub driver fixture', async () => {
    const grant = await requestGrant(STAGE_RENDERER_ID)
    const reply = await exchangeJson(grant, { op: 'pullRows' })
    expect(reply).toMatchObject({ cached: 1 })
    const rows = (reply as { rows: Array<Record<string, unknown>> }).rows
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      modelId: STUB_DEMO_MODEL.modelId,
      profileId: STUB_DEMO_MODEL.profileId,
    })
    expect(fixture.stageProbe.started).toBe(1)
  })

  it('runs multimodal-sdk through its media host, asset binding and graph run', async () => {
    const grant = await requestGrant(MULTIMODAL_ID)
    const reply = await exchangeJson(grant, { op: 'runAudioAsset' })
    expect(reply).toMatchObject({
      matches: true,
      outcome: 'completed',
    })
    expect(fixture.multimodalProbe.runs).toBe(1)
  })

  it('runs plugin-sdk through a real plugin source, load and SDK handoff', async () => {
    const grant = await requestGrant(PLUGIN_ID)
    await expect(exchangeJson(grant, { op: 'format', text: 'hello' })).resolves.toEqual({
      text: 'plugin:hello',
    })
    expect(fixture.pluginProbe.handoffs).toEqual([PLUGIN_ADDRESS])
    expect(fixture.pluginProbe.stateAfterLoad).toBe(RegistryState.Loaded)
    expect(fixture.pluginProbe.sdkStatusAfterLoad).toBe(SdkStatus.HandedOff)
  })

  it('runs server-sdk through a real ephemeral WebSocket hub and delivers an event', async () => {
    expect(fixture.serverProbe.authenticatedSignals).toBeGreaterThan(0)
    const grant = await requestGrant(SERVER_ID)
    const text = 'hello from the platform-managed server sdk'
    await expect(exchangeJson(grant, { op: 'send', text })).resolves.toEqual({ sent: true })
    await waitFor(() => fixture.serverProbe.receivedTexts.includes(text), 'the real server hub to receive input:text')
    expect(fixture.serverProbe.clientsCreated).toBe(1)
    expect(fixture.serverProbe.connectionsOpened).toBe(1)
  })

  it('stops every managed SDK and releases its real host resources', async () => {
    await expect(caller.stop()).resolves.toBe('stopped')
    await expect(host.stop()).resolves.toBe('stopped')
    expect(host.state).toBe('Stopped')
    expect(host.sdks.every(sdk => sdk.state === 'Stopped' && sdk.outcome === 'stopped')).toBe(true)
    expect(fixture.workerSessions[0]?.client.state).toBe('closed')
    expect(fixture.inferenceProbe.terminated).toBe(1)
    expect(fixture.stageProbe.closed).toBe(1)
    expect(fixture.pluginProbe.disabled).toBe(1)
    await waitFor(
      () => fixture.serverProbe.connectionsClosed === fixture.serverProbe.connectionsOpened,
      'the real server hub connections to close',
    )
  })
})

type SdkE2EFixture = Awaited<ReturnType<typeof createSdkE2EFixture>>

const COOPERATION_PLATFORM_ID = 'platform-sdk-e2e-cooperation'
const LEFT_ID = 'cooperation-left'
const RIGHT_ID = 'cooperation-right'
const COOPERATION_CHAIN = [
  STORAGE_ID,
  WORKER_ID,
  INFERENCE_ID,
  STAGE_RENDERER_ID,
  MULTIMODAL_ID,
  PLUGIN_ID,
  SERVER_ID,
] as const

describe('local and remote SDK cooperation', () => {
  let leftFixture: SdkE2EFixture
  let rightFixture: SdkE2EFixture
  let left: PlatformInstance
  let right: PlatformInstance
  let leftPort: CooperationPort
  let rightPort: CooperationPort
  let channel: MessageChannel

  beforeAll(async () => {
    leftFixture = await createSdkE2EFixture()
    rightFixture = await createSdkE2EFixture()
    channel = new MessageChannel()
    leftPort = createCooperationPort({
      remoteInstanceId: RIGHT_ID,
      getInstance: () => left,
    })
    rightPort = createCooperationPort({
      remoteInstanceId: LEFT_ID,
      getInstance: () => right,
    })
    left = createPlatformInstance({
      platformId: COOPERATION_PLATFORM_ID,
      instanceId: LEFT_ID,
      role: 'master',
      host: leftFixture.host,
      sdks: leftFixture.definitions.map(definition => withCooperation(definition, leftPort)),
      transport: createMessagePortPlatformTransport({
        peers: [
          { instanceId: RIGHT_ID, port: channel.port1 },
        ],
        requestTimeoutMs: 10_000,
      }),
    })
    right = createPlatformInstance({
      platformId: COOPERATION_PLATFORM_ID,
      instanceId: RIGHT_ID,
      role: 'slave',
      host: rightFixture.host,
      sdks: rightFixture.definitions.map(definition => withCooperation(definition, rightPort)),
      transport: createMessagePortPlatformTransport({
        peers: [
          { instanceId: LEFT_ID, port: channel.port2 },
        ],
        requestTimeoutMs: 10_000,
      }),
    })

    try {
      await left.start()
      await right.start()
    }
    catch (error) {
      await right?.stop().catch(() => {})
      await left?.stop().catch(() => {})
      await rightFixture?.dispose()
      await leftFixture?.dispose()
      throw error
    }
  })

  beforeEach(() => {
    leftPort.clearRoutes()
    rightPort.clearRoutes()
  })

  afterAll(async () => {
    await Promise.all([
      leftPort?.clearGrants(),
      rightPort?.clearGrants(),
    ])
    await right?.stop()
    await left?.stop()
    await rightFixture?.dispose()
    await leftFixture?.dispose()
  })

  it('starts all seven SDK packages on both peering platform instances', async () => {
    const views = await Promise.all([
      left.enumerate(),
      right.enumerate(),
    ])
    for (const membership of views) {
      expect(membership.complete).toBe(true)
      expect(membership.sdks.filter(sdk => sdk.state === 'Active').map(sdk => sdk.identity).sort())
        .toEqual([
          ...SDK_IDS,
          ...SDK_IDS,
        ].sort())
    }
    expect(left.platformState).toBe('Serving')
    expect(right.platformState).toBe('Serving')
    expect(left.sdks.map(sdk => sdk.identity).sort()).toEqual([...SDK_IDS].sort())
    expect(right.sdks.map(sdk => sdk.identity).sort()).toEqual([...SDK_IDS].sort())
  })

  it.each(SDK_IDS)('gives the same %s outcome with no route and a remote-self SDK route', async (sdkIdentity) => {
    const nonce = `direct:${sdkIdentity}`
    const request = createNativeRequest(sdkIdentity, nonce)

    const localReply: unknown = JSON.parse(decoder.decode(await leftPort.callLocal(sdkIdentity, request)))
    await verifyNativeReply(sdkIdentity, nonce, localReply, leftFixture)

    leftPort.setRoute(sdkIdentity, { target: sdkIdentity, placement: 'remote' })
    const remoteReply: unknown = JSON.parse(decoder.decode(await leftPort.callLocal(sdkIdentity, request)))
    await verifyNativeReply(sdkIdentity, nonce, remoteReply, rightFixture)

    expect(comparableNativeReply(sdkIdentity, nonce, remoteReply))
      .toEqual(comparableNativeReply(sdkIdentity, nonce, localReply))
  })

  it('reuses a long-lived grant for repeated SDK-routed remote calls', async () => {
    await leftPort.clearGrants()
    const before = { ...leftPort.grantStats }
    leftPort.setRoute(PLUGIN_ID, { target: PLUGIN_ID, placement: 'remote' })

    const firstNonce = 'grant-reuse:first'
    const firstReply: unknown = JSON.parse(decoder.decode(
      await leftPort.callLocal(PLUGIN_ID, createNativeRequest(PLUGIN_ID, firstNonce)),
    ))
    await verifyNativeReply(PLUGIN_ID, firstNonce, firstReply, rightFixture)

    leftPort.clearRoutes()
    leftPort.setRoute(PLUGIN_ID, { target: PLUGIN_ID, placement: 'remote' })
    const secondNonce = 'grant-reuse:second'
    const secondReply: unknown = JSON.parse(decoder.decode(
      await leftPort.callLocal(PLUGIN_ID, createNativeRequest(PLUGIN_ID, secondNonce)),
    ))
    await verifyNativeReply(PLUGIN_ID, secondNonce, secondReply, rightFixture)
    expect(leftPort.grantStats).toEqual({
      requests: before.requests + 1,
      reuses: before.reuses + 1,
    })

    await leftPort.clearGrants()
    const afterClear = { ...leftPort.grantStats }
    const thirdNonce = 'grant-reuse:third'
    const thirdReply: unknown = JSON.parse(decoder.decode(
      await leftPort.callLocal(PLUGIN_ID, createNativeRequest(PLUGIN_ID, thirdNonce)),
    ))
    await verifyNativeReply(PLUGIN_ID, thirdNonce, thirdReply, rightFixture)
    expect(leftPort.grantStats.requests).toBe(afterClear.requests + 1)
  })

  const orderedPairs = SDK_IDS.flatMap(source => SDK_IDS
    .filter(target => target !== source)
    .map(target => ({ source, target })))
  const entrySides = ['left', 'right'] as const
  const placements = ['local', 'remote'] as const
  const pairCases = orderedPairs.flatMap(pair => entrySides.flatMap(entrySide => placements.map(placement => ({
    ...pair,
    entrySide,
    placement,
  }))))

  it.each(pairCases)(
    'cooperates: $source to $target from $entrySide scope through a $placement SDK route',
    async ({ source, target, entrySide, placement }) => {
      const nonce = `pair:${source}:${target}:${entrySide}:${placement}`
      const entryPort = entrySide === 'left'
        ? leftPort
        : rightPort
      entryPort.setRoute(source, { target, placement })
      const replyBytes = await entryPort.callLocal(source, createNativeRequest(target, nonce))
      const reply: unknown = JSON.parse(decoder.decode(replyBytes))
      const targetFixture = (entrySide === 'left') === (placement === 'local')
        ? leftFixture
        : rightFixture
      await verifyNativeReply(target, nonce, reply, targetFixture)
    },
  )

  const chainCases = entrySides.flatMap(entrySide => Array.from(
    { length: 2 ** (COOPERATION_CHAIN.length - 1) },
    (_, mask) => {
      const hops = COOPERATION_CHAIN.slice(0, -1).map((_, index) => (
        (mask & (1 << index)) === 0
          ? 'local'
          : 'remote'
      )) as Placement[]
      return {
        entrySide,
        hops,
        labels: hops.map(hop => hop === 'local'
          ? 'L'
          : 'R').join(''),
      }
    },
  ))

  it.each(chainCases)(
    'runs the seven-SDK chain from $entrySide scope through $labels SDK routes',
    async ({ entrySide, hops, labels }) => {
      const nonce = `chain:${entrySide}:${labels}`
      let currentSide: 'left' | 'right' = entrySide
      for (let index = 0; index < COOPERATION_CHAIN.length - 1; index++) {
        const port = currentSide === 'left'
          ? leftPort
          : rightPort
        port.setRoute(COOPERATION_CHAIN[index], {
          target: COOPERATION_CHAIN[index + 1],
          placement: hops[index],
        })
        if (hops[index] === 'remote') {
          currentSide = currentSide === 'left'
            ? 'right'
            : 'left'
        }
      }

      const entryPort = entrySide === 'left'
        ? leftPort
        : rightPort
      const replyBytes = await entryPort.callLocal(COOPERATION_CHAIN[0], createNativeRequest(SERVER_ID, nonce))
      const reply: unknown = JSON.parse(decoder.decode(replyBytes))
      const targetFixture = currentSide === 'left'
        ? leftFixture
        : rightFixture
      await verifyNativeReply(SERVER_ID, nonce, reply, targetFixture)
    },
  )
})
