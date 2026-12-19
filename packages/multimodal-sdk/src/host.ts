import type { GraphRunOptions } from './graph'
import type { AvailableSource, SourceRequirement } from './source'
import type {
  AudioMediaAsset,
  GraphNodeDefinition,
  GraphPort,
  GraphSpec,
  ImageInfo,
  MediaAsset,
  NewMediaAsset,
  VideoInfo,
} from './types'

import { GraphNodeRegistry, createGraphRun, defineNode } from './graph'
import { availableSourceOf, filterAvailableSources, sourceDeclarationOf, sourceSatisfies } from './source'
import { MultimodalError } from './types'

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
  sources?: Readonly<Record<string, string>>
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
      ...this.assets.values(),
    ].map(availableSourceOf)
  }

  sourcesFor(requirement: SourceRequirement): readonly AvailableSource[] {
    return filterAvailableSources(this.availableSources(), requirement)
  }

  removeAsset(id: string): boolean {
    return this.assets.delete(id)
  }

  registerNode<TConfig>(definition: GraphNodeDefinition<TConfig>): this {
    this.nodes.register(definition)
    return this
  }

  startGraph(spec: GraphSpec, options: StartGraphOptions = {}): ReturnType<typeof createGraphRun> {
    const boundSpec = this.bindSourceInputs(spec, options.sources)
    const run = createGraphRun(this.nextId('run'), boundSpec, this.nodes, {
      capacity: options.capacity ?? this.capacity,
    })
    void run.start()
    return run
  }

  private bindSourceInputs(spec: GraphSpec, bindings?: Readonly<Record<string, string>>): GraphSpec {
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
      if ('assetId' in config)
        throw new MultimodalError('invalid-graph', `Source input ${node.id} must not name an asset; bind a source for the run instead.`)

      const sourceId = bindings?.[node.id]
      if (!sourceId)
        throw new MultimodalError('invalid-graph', `Source input ${node.id} has no bound source.`)
      const asset = this.getAsset(sourceId)
      if (!sourceSatisfies(sourceDeclarationOf(asset), accepts))
        throw new MultimodalError('invalid-graph', `Source ${sourceId} does not meet the requirement of ${node.id}.`)
      return {
        ...node,
        config: { assetId: asset.id },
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
      ports(config: { assetId: string }): { inputs: GraphPort[], outputs: GraphPort[] } {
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
      },
      create(config: { assetId: string }) {
        return {
          run: async (context) => {
            await context.emit('out', host.getAsset(config.assetId))
          },
        }
      },
    }))
  }
}

export function createMediaHost(options?: MediaHostOptions): MediaHost {
  return new MediaHost(options)
}
