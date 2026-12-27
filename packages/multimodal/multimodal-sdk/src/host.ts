import type { GraphRunOptions } from './graph'
import type { AvailableSource, SourceConnection, SourceRequirement, SourceSession } from './source'
import type {
  AudioMediaAsset,
  GraphNodeDescriptor,
  GraphNodeDefinition,
  GraphPort,
  GraphSpec,
  ImageInfo,
  MediaAsset,
  NewMediaAsset,
  VideoInfo,
} from './types'

import { createGraphRun, defineNode, GraphNodeRegistry } from './graph'
import { listMultimodalGraphNodes } from './graph-nodes'
import { availableSourceOf, filterAvailableSources, sourceDeclarationOf, sourceSatisfies } from './source'
import { MultimodalError } from './types'
import { createVideoSamplerNode } from './video-sampler'

const DEFAULT_HOST_ID = 'multimodal-host'

function validateInfo(kind: MediaAsset['kind'], info: MediaAsset['info']): void {
  if (kind === 'image') {
    const candidate = info as { width?: number, height?: number }
    if (!Number.isFinite(candidate.width) || !Number.isFinite(candidate.height) || !candidate.width || !candidate.height)
      throw new MultimodalError('invalid-argument', 'An image needs positive width and height.')
  }
  else if (kind === 'audio') {
    const candidate = info as { sampleRate?: number, channels?: number, durationMs?: number }
    if (!Number.isFinite(candidate.sampleRate) || !candidate.sampleRate || !candidate.channels || !Number.isFinite(candidate.durationMs))
      throw new MultimodalError('invalid-argument', 'Audio needs sampleRate, channels and durationMs.')
  }
  else {
    const candidate = info as { width?: number, height?: number, durationMs?: number }
    if (!Number.isFinite(candidate.width) || !Number.isFinite(candidate.height) || !candidate.width || !candidate.height || !Number.isFinite(candidate.durationMs))
      throw new MultimodalError('invalid-argument', 'Video needs width, height and durationMs.')
  }
}

export interface MediaHostOptions {
  id?: string
  capacity?: number
}

export interface SourceInputConfig {
  accepts: SourceRequirement
}

export interface StartGraphOptions extends GraphRunOptions {
  /** Bound per `source.input` node id for this run. A null-prototype map is accepted as a record. */
  sources?: Readonly<Record<string, string | SourceConnection>>
}

/**
 * Owns the runtime-scoped values of the SDK. The host creates references,
 * keeps immutable media, runs graphs and releases live resources. It does not
 * capture, call a provider or persist anything itself.
 */
export class MediaHost {
  readonly id: string
  readonly nodes = new GraphNodeRegistry()
  private readonly assets = new Map<string, MediaAsset>()
  private readonly registeredSources = new Map<string, SourceConnection>()
  private sequence = 0
  private readonly capacity?: number

  constructor(options: MediaHostOptions = {}) {
    this.id = options.id ?? DEFAULT_HOST_ID
    this.capacity = options.capacity
    this.registerBuiltins()
  }

  private nextId(kind: string): string {
    this.sequence++
    return `${this.id}:${kind}:${this.sequence}`
  }

  /**
   * Registers immutable media. A derivation with a parent inherits the
   * parent's origin; an original owns a new origin reference.
   */
  registerAsset(input: NewMediaAsset): MediaAsset {
    validateInfo(input.kind, input.info)
    const id = this.nextId('asset')
    const parent = input.parentId
      ? this.assets.get(input.parentId)
      : undefined
    if (input.parentId && !parent)
      throw new MultimodalError('not-found', `Unknown parent asset: ${input.parentId}.`)

    const originId = input.originId ?? parent?.originId ?? id
    if (originId !== id && !this.assets.has(originId))
      throw new MultimodalError('not-found', `Unknown origin asset: ${originId}.`)

    const derivation = input.derivation
      ? Object.freeze({ ...input.derivation })
      : undefined
    const coverage = Object.freeze([
      ...(input.coverage ?? []),
    ].map(span => Object.freeze({ ...span })))
    const warnings = Object.freeze([
      ...(input.warnings ?? []),
    ].map(warning => Object.freeze({ ...warning })))
    const base = {
      id,
      bytes: input.bytes,
      mediaType: input.mediaType,
      originId,
      coverage,
      warnings,
    }

    let asset: MediaAsset
    if (input.kind === 'image') {
      asset = Object.freeze({
        ...base,
        kind: 'image' as const,
        info: Object.freeze({ ...(input.info as ImageInfo) }),
        parentId: input.parentId,
        derivation,
      })
    }
    else if (input.kind === 'audio') {
      asset = Object.freeze({
        ...base,
        kind: 'audio' as const,
        info: Object.freeze({ ...(input.info as AudioMediaAsset['info']) }),
        parentId: input.parentId,
        derivation,
      })
    }
    else {
      asset = Object.freeze({
        ...base,
        kind: 'video' as const,
        info: Object.freeze({ ...(input.info as VideoInfo) }),
        parentId: input.parentId,
        derivation,
      })
    }

    this.assets.set(id, asset)
    return asset
  }

  getAsset(id: string): MediaAsset {
    const asset = this.assets.get(id)
    if (!asset)
      throw new MultimodalError('not-found', `Unknown asset: ${id}.`)
    return asset
  }

  hasAsset(id: string): boolean {
    return this.assets.has(id)
  }

  availableSources(): readonly AvailableSource[] {
    return [
      ...[
        ...this.assets.values(),
      ].map(availableSourceOf),
      ...[
        ...this.registeredSources.values(),
      ].map(({ id, label, kind, declaration }) => ({
        id,
        label,
        kind,
        declaration,
      })),
    ]
  }

  /** A registered live source, as opposed to a retained asset. */
  getSource(id: string): SourceConnection | undefined {
    return this.registeredSources.get(id)
  }

  sourcesFor(requirement: SourceRequirement): readonly AvailableSource[] {
    return filterAvailableSources(this.availableSources(), requirement)
  }

  removeAsset(id: string): boolean {
    return this.assets.delete(id)
  }

  registerSource(source: SourceConnection): this {
    if (this.assets.has(source.id) || this.registeredSources.has(source.id))
      throw new MultimodalError('invalid-argument', `Source already exists: ${source.id}.`)
    this.registeredSources.set(source.id, source)
    return this
  }

  removeSource(id: string): boolean {
    return this.registeredSources.delete(id)
  }

  registerNode<TConfig>(definition: GraphNodeDefinition<TConfig>): this {
    this.nodes.register(definition)
    return this
  }

  /**
   * Build and validate a run without starting it. A virtual source uses this
   * so capture begins when its consumer opens the sink, not at configuration.
   */
  prepareGraph(spec: GraphSpec, options: StartGraphOptions = {}): ReturnType<typeof createGraphRun> {
    const boundSpec = this.bindSourceInputs(spec, options.sources)
    return createGraphRun(this.nextId('run'), boundSpec, this.nodes, {
      capacity: options.capacity ?? this.capacity,
    })
  }

  startGraph(spec: GraphSpec, options: StartGraphOptions = {}): ReturnType<typeof createGraphRun> {
    const run = this.prepareGraph(spec, options)
    void run.start()
    return run
  }

  /**
   * Serializable ports of definitions that opted into remote enumeration.
   * Definitions carrying closures are deliberately absent.
   */
  listGraphNodeDescriptors(): GraphNodeDescriptor[] {
    return this.nodes.list().flatMap((definition) => {
      if (!definition.describe)
        return []
      const ports = definition.describe()
      return [{
        type: definition.type,
        version: definition.version,
        inputs: ports.inputs,
        outputs: ports.outputs,
      }]
    })
  }

  private bindSourceInputs(spec: GraphSpec, bindings?: Readonly<Record<string, string | SourceConnection>>): GraphSpec {
    const inputIds = new Set<string>()
    const nodes = spec.nodes.map((node) => {
      if (node.type !== 'source.input')
        return node
      inputIds.add(node.id)

      const config = node.config
      if (!config || typeof config !== 'object')
        throw new MultimodalError('invalid-graph', `Source input ${node.id} must declare accepts.`)
      const accepts = (config as Partial<SourceInputConfig>).accepts
      if (!accepts)
        throw new MultimodalError('invalid-graph', `Source input ${node.id} must declare accepts.`)
      if ('assetId' in config || 'connection' in config)
        throw new MultimodalError('invalid-graph', `Source input ${node.id} must not name a source; bind one for the run instead.`)

      const binding = bindings?.[node.id]
      if (!binding)
        throw new MultimodalError('invalid-graph', `Source input ${node.id} has no bound source.`)

      let asset: MediaAsset | undefined
      let connection: SourceConnection | undefined
      if (typeof binding === 'string') {
        asset = this.assets.get(binding)
        connection = this.registeredSources.get(binding)
        if (!asset && !connection)
          throw new MultimodalError('not-found', `Unknown source: ${binding}.`)
      }
      else {
        connection = binding
      }

      const declaration = asset
        ? sourceDeclarationOf(asset)
        : connection!.declaration
      if (!sourceSatisfies(declaration, accepts)) {
        throw new MultimodalError('invalid-graph', `Source ${typeof binding === 'string'
          ? binding
          : binding.id} does not meet the requirement of ${node.id}.`)
      }
      return {
        ...node,
        config: asset
          ? { assetId: asset.id }
          : { connection: connection! },
      }
    })

    if (bindings) {
      for (const inputId of Object.keys(bindings)) {
        if (!inputIds.has(inputId))
          throw new MultimodalError('invalid-argument', `Unknown source input binding: ${inputId}.`)
      }
    }
    return { ...spec, nodes }
  }

  private registerBuiltins(): void {
    const host = this
    this.nodes.register(defineNode({
      type: 'source.input',
      version: 1,
      describe: () => ({
        inputs: [],
        outputs: [{
          name: 'out',
          kind: 'source',
          mode: 'either',
          delivery: 'stream',
        }],
      }),
      ports(config: BoundSourceConfig): { inputs: GraphPort[], outputs: GraphPort[] } {
        if ('assetId' in config) {
          const asset = host.getAsset(config.assetId)
          return {
            inputs: [],
            outputs: [
              {
                name: 'out',
                kind: asset.kind,
                mode: 'recorded',
                delivery: 'result',
                provides: sourceDeclarationOf(asset),
              },
            ],
          }
        }

        const { connection } = config
        return {
          inputs: [],
          outputs: [
            {
              name: 'out',
              kind: connection.kind,
              mode: connection.declaration.timing,
              delivery: 'stream',
              provides: connection.declaration,
            },
          ],
        }
      },
      create(config: BoundSourceConfig) {
        if ('assetId' in config) {
          return {
            run: async (context) => {
              await context.emit('out', host.getAsset(config.assetId))
            },
          }
        }

        let session: SourceSession | undefined
        let closing: Promise<void> | undefined
        let onAbort: (() => void) | undefined
        const closeSession = (): Promise<void> => {
          if (!session)
            return Promise.resolve()
          closing ??= Promise.resolve().then(() => session!.close())
          return closing
        }

        return {
          open: async (context) => {
            session = await config.connection.open({ signal: context.signal })
            onAbort = () => {
              void closeSession().catch(() => {})
            }
            if (context.signal.aborted) {
              await closeSession()
              return
            }
            context.signal.addEventListener('abort', onAbort, { once: true })
          },
          run: async (context) => {
            if (!session)
              throw new MultimodalError('node-failed', 'The source was not opened.')
            try {
              for await (const value of session.values) {
                if (context.signal.aborted)
                  break
                await context.emit('out', value)
              }
            }
            finally {
              if (onAbort)
                context.signal.removeEventListener('abort', onAbort)
              await closeSession()
            }
          },
        }
      },
    }))

    this.nodes.register(createVideoSamplerNode())

    for (const definition of listMultimodalGraphNodes())
      this.nodes.register(definition)
  }
}

type BoundSourceConfig = { assetId: string } | { connection: SourceConnection }

export function createMediaHost(options?: MediaHostOptions): MediaHost {
  return new MediaHost(options)
}
