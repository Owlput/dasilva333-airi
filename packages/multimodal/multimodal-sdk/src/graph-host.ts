import type { MediaHost } from './host'
import type { AvailableSource, SourceConnection } from './source'
import type { GraphNodeDescriptor, GraphSpec, RunOutcome } from './types'

import { createMediaHost } from './host'
import { MultimodalError } from './types'

export const MULTIMODAL_SDK_IDENTITY = 'multimodal'
export const MULTIMODAL_GRAPH_PROTOCOL = 'airi-multimodal-graph/v1'
export const VIRTUAL_VIDEO_SINK_ID = 'virtual-video'

export interface GraphSinkDescriptor {
  id: string
  label: string
  accepts: {
    kind: string
    mode: 'live' | 'recorded' | 'either'
  }
}

export interface MediaGraphCatalog {
  nodes: readonly GraphNodeDescriptor[]
  sources: readonly AvailableSource[]
  sinks: readonly GraphSinkDescriptor[]
}

export interface MediaGraphConfiguration {
  graph: GraphSpec
  /** `source.input` node id → id of a source registered in this host. */
  sources: Readonly<Record<string, string>>
  sink: {
    id: string
    /** Named graph output consumed by the sink. */
    output: string
  }
}

export interface MediaGraphConfigurationResult {
  /** Source owned by this host. Other parties reference it without resolving it. */
  sourceId: string
}

const VIRTUAL_VIDEO_SINK: GraphSinkDescriptor = {
  id: VIRTUAL_VIDEO_SINK_ID,
  label: 'Virtual video output',
  accepts: {
    kind: 'video-frame',
    mode: 'live',
  },
}

export interface MultimodalGraphHostOptions {
  host?: MediaHost
  id?: string
}

function generatedHostId(): string {
  return `multimodal-graph-${globalThis.crypto.randomUUID().slice(0, 8)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorPayload(error: unknown): { message: string, code?: string } {
  const message = error instanceof Error ? error.message : String(error)
  const code = error instanceof MultimodalError ? error.code : undefined
  return { message, ...(code === undefined ? {} : { code }) }
}

/**
 * The per-tab multimodal service. It owns the graph registry and sources and
 * carries out configuration requests in that instance. Node/source/sink
 * descriptors are metadata; the implementations never leave this instance.
 */
export class MultimodalGraphHost {
  readonly host: MediaHost
  private readonly sinks = new Map<string, GraphSinkDescriptor>([
    [VIRTUAL_VIDEO_SINK.id, VIRTUAL_VIDEO_SINK],
  ])
  private readonly active = new Map<string, {
    stop: () => Promise<RunOutcome>
    sourceId: string
  }>()
  private sequence = 0

  constructor(options: MultimodalGraphHostOptions = {}) {
    this.host = options.host ?? createMediaHost({ id: options.id ?? generatedHostId() })
  }

  catalog(): MediaGraphCatalog {
    return {
      nodes: this.host.listGraphNodeDescriptors(),
      sources: [...this.host.availableSources()],
      sinks: [...this.sinks.values()],
    }
  }

  configure(configuration: MediaGraphConfiguration): MediaGraphConfigurationResult {
    if (!isRecord(configuration) || !isRecord(configuration.sink) || !isRecord(configuration.graph))
      throw new MultimodalError('invalid-argument', 'A graph configuration needs a graph and a sink.')

    const sink = this.sinks.get(configuration.sink.id)
    if (!sink)
      throw new MultimodalError('not-found', `Unknown sink: ${String(configuration.sink.id)}.`)
    if (!configuration.graph.outputs.some(output => output.name === configuration.sink.output))
      throw new MultimodalError('invalid-graph', `Unknown sink output: ${String(configuration.sink.output)}.`)

    const run = this.host.prepareGraph(configuration.graph, {
      sources: configuration.sources,
    })

    const sourceId = `${this.host.id}:virtual-video:${++this.sequence}`
    let opened = false
    let closed = false
    let closeRun: Promise<RunOutcome> | undefined

    const close = async (): Promise<void> => {
      if (closed)
        return
      closed = true
      this.host.removeSource(sourceId)
      closeRun ??= run.stop()
      await closeRun
    }

    const source: SourceConnection = {
      id: sourceId,
      label: `Virtual video · ${sink.id}`,
      kind: sink.accepts.kind,
      declaration: {
        mediaKinds: ['video'],
        evidence: ['picture'],
        timing: 'live',
      },
      open: async ({ signal }) => {
        if (opened)
          throw new MultimodalError('invalid-argument', `Virtual source ${sourceId} was already consumed.`)
        opened = true
        if (signal.aborted) {
          await close()
          throw new MultimodalError('aborted', 'The virtual source was aborted before it opened.')
        }

        const output = run.open(configuration.sink.output)
        const iterator = output[Symbol.asyncIterator]()
        const onAbort = () => {
          void close()
        }
        signal.addEventListener('abort', onAbort, { once: true })

        const values: AsyncIterable<unknown> = {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                const result = await iterator.next()
                if (result.done)
                  await close()
                return result
              },
              async return() {
                try {
                  return (await iterator.return?.()) ?? { value: undefined, done: true }
                }
                finally {
                  await close()
                }
              },
              async throw(error) {
                try {
                  if (iterator.throw)
                    return await iterator.throw(error)
                  throw error
                }
                finally {
                  await close()
                }
              },
            }
          },
        }

        void run.start()
        return {
          values,
          async close() {
            signal.removeEventListener('abort', onAbort)
            await close()
          },
        }
      },
    }

    this.host.registerSource(source)
    this.active.set(sourceId, {
      sourceId,
      stop: () => run.stop(),
    })
    void run.outcome.finally(() => {
      this.host.removeSource(sourceId)
      this.active.delete(sourceId)
    })

    return { sourceId }
  }

  async release(sourceId: string): Promise<void> {
    const active = this.active.get(sourceId)
    if (active)
      await active.stop()
    this.host.removeSource(sourceId)
  }

  async dispose(): Promise<void> {
    const active = [...this.active.values()]
    this.active.clear()
    for (const sourceId of active.map(entry => entry.sourceId))
      this.host.removeSource(sourceId)
    await Promise.allSettled(active.map(entry => entry.stop()))
  }
}

type GraphHostRequest
  = | { protocol: typeof MULTIMODAL_GRAPH_PROTOCOL, id: string, op: 'catalog' }
    | { protocol: typeof MULTIMODAL_GRAPH_PROTOCOL, id: string, op: 'configure', configuration: MediaGraphConfiguration }
    | { protocol: typeof MULTIMODAL_GRAPH_PROTOCOL, id: string, op: 'release', sourceId: string }

type GraphHostReply
  = | { protocol: typeof MULTIMODAL_GRAPH_PROTOCOL, id: string, ok: true, value?: unknown }
    | { protocol: typeof MULTIMODAL_GRAPH_PROTOCOL, id: string, ok: false, error: { message: string, code?: string } }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function encodeJson(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

function decodeRequest(bytes: Uint8Array): GraphHostRequest {
  const value: unknown = JSON.parse(decoder.decode(bytes))
  if (!isRecord(value)
    || value.protocol !== MULTIMODAL_GRAPH_PROTOCOL
    || typeof value.id !== 'string'
    || typeof value.op !== 'string') {
    throw new Error('Malformed multimodal graph host request.')
  }
  if (value.op === 'catalog')
    return { protocol: MULTIMODAL_GRAPH_PROTOCOL, id: value.id, op: 'catalog' }
  if (value.op === 'configure' && isRecord(value.configuration)) {
    return {
      protocol: MULTIMODAL_GRAPH_PROTOCOL,
      id: value.id,
      op: 'configure',
      configuration: value.configuration as unknown as MediaGraphConfiguration,
    }
  }
  if (value.op === 'release' && typeof value.sourceId === 'string')
    return { protocol: MULTIMODAL_GRAPH_PROTOCOL, id: value.id, op: 'release', sourceId: value.sourceId }
  throw new Error('Malformed multimodal graph host request.')
}

export interface MultimodalGraphService {
  /** Metadata supplied by the host's SDK declaration. */
  readonly declaration: {
    readonly protocol: typeof MULTIMODAL_GRAPH_PROTOCOL
    readonly catalogs: readonly string[]
  }
  receive: (bytes: Uint8Array) => Promise<Uint8Array>
  dispose: () => Promise<void>
}

/** The platform-facing bytes boundary for one {@link MultimodalGraphHost}. */
export function createMultimodalGraphService(host: MultimodalGraphHost): MultimodalGraphService {
  return {
    declaration: {
      protocol: MULTIMODAL_GRAPH_PROTOCOL,
      catalogs: ['nodes', 'sources', 'sinks'],
    },
    async receive(bytes) {
      let id = ''
      try {
        const request = decodeRequest(bytes)
        id = request.id
        let value: unknown
        if (request.op === 'catalog') {
          value = host.catalog()
        }
        else if (request.op === 'configure') {
          value = host.configure(request.configuration)
        }
        else {
          await host.release(request.sourceId)
        }
        return encodeJson({
          protocol: MULTIMODAL_GRAPH_PROTOCOL,
          id,
          ok: true,
          ...(value === undefined ? {} : { value }),
        } satisfies GraphHostReply)
      }
      catch (error) {
        return encodeJson({
          protocol: MULTIMODAL_GRAPH_PROTOCOL,
          id,
          ok: false,
          error: errorPayload(error),
        } satisfies GraphHostReply)
      }
    },
    dispose: () => host.dispose(),
  }
}

export interface MultimodalSdkApi {
  catalog: () => MediaGraphCatalog
  configure: (configuration: MediaGraphConfiguration) => MediaGraphConfigurationResult
  release: (sourceId: string) => Promise<void>
}

export interface MultimodalSdkDefinition {
  readonly identity: typeof MULTIMODAL_SDK_IDENTITY
  readonly declaration: MultimodalGraphService['declaration']
  start: () => {
    api: MultimodalSdkApi
    receive: MultimodalGraphService['receive']
    stop: MultimodalGraphService['dispose']
  }
}

/**
 * The multimodal SDK's platform entry. The graph host is part of this SDK
 * instance, not a separate platform SDK identity.
 */
export function createMultimodalSdkDefinition(host: MultimodalGraphHost): MultimodalSdkDefinition {
  const service = createMultimodalGraphService(host)
  return {
    identity: MULTIMODAL_SDK_IDENTITY,
    declaration: service.declaration,
    start: () => ({
      api: {
        catalog: () => host.catalog(),
        configure: configuration => host.configure(configuration),
        release: sourceId => host.release(sourceId),
      },
      receive: service.receive,
      stop: service.dispose,
    }),
  }
}

export type MultimodalGraphExchange = (message: Uint8Array) => Promise<Uint8Array>

export interface MultimodalGraphClient {
  catalog: () => Promise<MediaGraphCatalog>
  configure: (configuration: MediaGraphConfiguration) => Promise<MediaGraphConfigurationResult>
  release: (sourceId: string) => Promise<void>
}

type GraphHostRequestPayload
  = | { op: 'catalog' }
    | { op: 'configure', configuration: MediaGraphConfiguration }
    | { op: 'release', sourceId: string }

/** A client over any byte exchange; the platform adapter is supplied by the app. */
export function createMultimodalGraphClient(exchange: MultimodalGraphExchange): MultimodalGraphClient {
  let sequence = 0

  async function request(message: GraphHostRequestPayload): Promise<unknown> {
    const id = `graph-${++sequence}`
    const replyBytes = await exchange(encodeJson({
      ...message,
      protocol: MULTIMODAL_GRAPH_PROTOCOL,
      id,
    } as GraphHostRequest))
    let reply: unknown
    try {
      reply = JSON.parse(decoder.decode(replyBytes))
    }
    catch {
      throw new Error('The multimodal graph host returned malformed JSON.')
    }
    if (!isRecord(reply) || reply.protocol !== MULTIMODAL_GRAPH_PROTOCOL || reply.id !== id)
      throw new Error('The multimodal graph host returned an unexpected reply.')
    if (reply.ok !== true) {
      const error = isRecord(reply.error) ? reply.error : {}
      const messageText = typeof error.message === 'string' ? error.message : 'Multimodal graph host request failed.'
      throw new MultimodalError(
        typeof error.code === 'string' ? error.code as MultimodalError['code'] : 'node-failed',
        messageText,
      )
    }
    return reply.value
  }

  return {
    async catalog() {
      return await request({ op: 'catalog' }) as MediaGraphCatalog
    },
    async configure(configuration) {
      return await request({ op: 'configure', configuration }) as MediaGraphConfigurationResult
    },
    async release(sourceId) {
      await request({ op: 'release', sourceId })
    },
  }
}
