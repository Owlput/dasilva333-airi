import type {
  GraphNode,
  GraphNodeDefinition,
  GraphOutputSpec,
  GraphPort,
  GraphSpec,
  NodeContext,
  NodePorts,
  OverflowPolicy,
  RunOutcome,
  RunState,
  TimeSpan,
} from './types'

import { sourceSatisfies } from './source'
import { errorMessage, MultimodalError } from './types'

const DEFAULT_CAPACITY = 16

export interface DroppedRange {
  target: string
  policy: 'drop-oldest' | 'drop-newest'
  span?: TimeSpan
}

export interface GraphRunOptions {
  capacity?: number
}

interface BlockedWriter<T> {
  value: T
  resolve: () => void
}

interface WaitingReader<T> {
  resolve: (result: IteratorResult<T>) => void
  reject: (reason: unknown) => void
}

/**
 * A single-consumer, bounded, ordered channel. `block` makes push wait for
 * space. Drop policies report the omitted value through the callback. A child
 * consumer that stops iterating detaches without closing other subscriptions.
 */
class Channel<T> implements AsyncIterable<T>, AsyncIterator<T> {
  private readonly buffer: T[] = []
  private readonly readers: WaitingReader<T>[] = []
  private readonly writers: BlockedWriter<T>[] = []
  private closed = false
  private error: unknown
  private detached = false

  constructor(
    readonly name: string,
    readonly capacity: number,
    readonly policy: OverflowPolicy,
    private readonly onDrop: (value: T, policy: 'drop-oldest' | 'drop-newest') => void,
  ) {}

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this
  }

  private acceptWriter(): void {
    if (this.buffer.length >= this.capacity)
      return
    const writer = this.writers.shift()
    if (!writer)
      return
    this.buffer.push(writer.value)
    writer.resolve()
  }

  async push(value: T): Promise<void> {
    if (this.detached || this.closed)
      return

    if (this.readers.length > 0) {
      this.readers.shift()!.resolve({ value, done: false })
      return
    }
    if (this.buffer.length < this.capacity) {
      this.buffer.push(value)
      return
    }
    if (this.policy === 'drop-oldest') {
      const dropped = this.buffer.shift()
      this.buffer.push(value)
      if (dropped !== undefined)
        this.onDrop(dropped, 'drop-oldest')
      return
    }
    if (this.policy === 'drop-newest') {
      this.onDrop(value, 'drop-newest')
      return
    }
    if (this.policy === 'fail')
      throw new MultimodalError('overflow', `${this.name} reached its buffer limit.`)

    return new Promise<void>((resolve) => {
      this.writers.push({ value, resolve })
    })
  }

  next(): Promise<IteratorResult<T>> {
    if (this.buffer.length > 0) {
      const value = this.buffer.shift()!
      this.acceptWriter()
      return Promise.resolve({ value, done: false })
    }
    if (this.closed) {
      if (this.error !== undefined)
        return Promise.reject(this.error)
      return Promise.resolve({ value: undefined, done: true })
    }
    return new Promise((resolve, reject) => {
      this.readers.push({ resolve, reject })
    })
  }

  close(error?: unknown): void {
    if (this.closed)
      return
    this.closed = true
    this.error = error
    for (const reader of this.readers.splice(0)) {
      if (error === undefined)
        reader.resolve({ value: undefined, done: true })
      else
        reader.reject(error)
    }
    for (const writer of this.writers.splice(0))
      writer.resolve()
  }

  detach(): boolean {
    if (this.detached)
      return false
    const wasOpen = !this.closed
    this.detached = true
    this.buffer.length = 0
    this.closed = true
    for (const reader of this.readers.splice(0))
      reader.resolve({ value: undefined, done: true })
    for (const writer of this.writers.splice(0))
      writer.resolve()
    return wasOpen
  }

  async return(): Promise<IteratorResult<T>> {
    this.detach()
    return { value: undefined, done: true }
  }
}

function getPort(ports: readonly GraphPort[], name: string): GraphPort | undefined {
  return ports.find(port => port.name === name)
}

function modesCompatible(from: GraphPort, to: GraphPort): boolean {
  const left = from.mode ?? 'either'
  const right = to.mode ?? 'either'
  return left === 'either' || right === 'either' || left === right
}

function spanOf(value: unknown): TimeSpan | undefined {
  if (!value || typeof value !== 'object')
    return undefined
  const candidate = value as { startMs?: number, durationMs?: number, sampleRate?: number, channels?: readonly Float32Array[] }
  if (typeof candidate.startMs !== 'number')
    return undefined
  let durationMs = candidate.durationMs
  if (durationMs === undefined && candidate.sampleRate && candidate.channels?.[0])
    durationMs = candidate.channels[0].length / candidate.sampleRate * 1000
  if (durationMs === undefined)
    return undefined
  return { startMs: candidate.startMs, endMs: candidate.startMs + durationMs }
}

interface PreparedNode {
  id: string
  type: string
  version: number
  ports: NodePorts
  instance: GraphNode
}

interface OutputChannel {
  channel: Channel<unknown>
  spec: GraphOutputSpec
  detach: () => void
  subscribed: boolean
}

function createOutputChannel(
  spec: GraphOutputSpec,
  from: GraphPort,
  capacity: number,
  onDrop: (value: unknown, policy: 'drop-oldest' | 'drop-newest') => void,
): Channel<unknown> {
  const policy = spec.overflow ?? 'block'
  if (from.delivery === 'result' && (policy === 'drop-oldest' || policy === 'drop-newest'))
    throw new MultimodalError('invalid-graph', `Result output ${spec.name} cannot drop values.`)
  return new Channel(spec.name, capacity, policy, onDrop)
}

/**
 * Registry for plain-data graph nodes. A node instance receives its inputs as
 * async iterables and publishes values through the context emitter.
 */
export class GraphNodeRegistry {
  private readonly definitions = new Map<string, GraphNodeDefinition[]>()

  register<TConfig>(definition: GraphNodeDefinition<TConfig>): this {
    const stored: GraphNodeDefinition = {
      type: definition.type,
      version: definition.version,
      ports: config => definition.ports(config as TConfig),
      create: config => definition.create(config as TConfig),
      ...(definition.describe ? { describe: () => definition.describe!() } : {}),
    }
    const versions = this.definitions.get(definition.type) ?? []
    if (versions.some(existing => existing.version === definition.version))
      throw new MultimodalError('invalid-argument', `Node type ${definition.type}@${definition.version} is already registered.`)
    versions.push(stored)
    this.definitions.set(definition.type, versions)
    return this
  }

  get(type: string, version?: number): GraphNodeDefinition {
    const versions = this.definitions.get(type)
    if (!versions?.length)
      throw new MultimodalError('invalid-graph', `Unknown node type: ${type}.`)
    if (version !== undefined) {
      const definition = versions.find(candidate => candidate.version === version)
      if (!definition)
        throw new MultimodalError('invalid-graph', `Unknown node version: ${type}@${version}.`)
      return definition
    }
    if (versions.length > 1)
      throw new MultimodalError('invalid-graph', `Node type ${type} has multiple versions; state one explicitly.`)
    return versions[0]
  }

  list(): GraphNodeDefinition[] {
    return [
      ...this.definitions.values(),
    ].flat()
  }
}

export function defineNode<TConfig = unknown>(definition: GraphNodeDefinition<TConfig>): GraphNodeDefinition<TConfig> {
  if (!definition.type || !Number.isInteger(definition.version) || definition.version < 1)
    throw new MultimodalError('invalid-argument', 'A graph node needs a type and a positive integer version.')
  return definition
}

export interface GraphRunHandle {
  readonly id: string
  readonly state: RunState
  readonly outcome: Promise<RunOutcome>
  readonly dropped: readonly DroppedRange[]
  open: (name: string) => AsyncIterable<unknown>
  result: <T = unknown>(name: string) => Promise<T>
  stop: () => Promise<RunOutcome>
}

export class GraphRun implements GraphRunHandle {
  readonly id: string
  readonly outcome: Promise<RunOutcome>
  private readonly abortController = new AbortController()
  private readonly prepared: PreparedNode[]
  private readonly channels = new Set<Channel<unknown>>()
  private readonly channelsByNode = new Map<string, Channel<unknown>[]>()
  private readonly destinationMap = new Map<string, Channel<unknown>[]>()
  private readonly outputByName = new Map<string, OutputChannel>()
  private readonly droppedRanges: DroppedRange[] = []
  private readonly outcomeResolve: (outcome: RunOutcome) => void
  private stateValue: RunState = 'preparing'
  private stopRequested = false
  private failure: { message: string, nodeId?: string } | undefined
  private subscriptionCount = 0
  private hasSubscribed = false
  private readonly nodeInputs = new Map<string, Record<string, AsyncIterable<unknown>>>()
  private started = false

  constructor(
    id: string,
    spec: GraphSpec,
    registry: GraphNodeRegistry,
    options: GraphRunOptions = {},
  ) {
    this.id = id
    const capacity = options.capacity ?? DEFAULT_CAPACITY
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new MultimodalError('invalid-argument', 'Run capacity must be a positive integer.')

    this.prepared = this.compile(spec, registry)
    this.validateTopology(spec)

    let resolveOutcome!: (outcome: RunOutcome) => void
    this.outcome = new Promise<RunOutcome>((resolve) => {
      resolveOutcome = resolve
    })
    this.outcomeResolve = resolveOutcome

    this.abortController.signal.addEventListener('abort', () => {
      if (this.stateValue !== 'ended')
        this.setState('finishing')
      const reason = this.abortController.signal.reason ?? new MultimodalError('aborted', 'Run stopped.')
      for (const channel of this.channels)
        channel.close(reason)
    }, { once: true })

    this.buildLinks(spec, capacity)
  }

  get state(): RunState {
    return this.stateValue
  }

  get dropped(): readonly DroppedRange[] {
    return this.droppedRanges
  }

  private compile(spec: GraphSpec, registry: GraphNodeRegistry) {
    const ids = new Set<string>()
    const prepared: PreparedNode[] = []
    for (const node of spec.nodes) {
      if (ids.has(node.id))
        throw new MultimodalError('invalid-graph', `Duplicate node id: ${node.id}.`)
      ids.add(node.id)

      const definition = registry.get(node.type, node.version)
      let ports: NodePorts
      let instance: GraphNode
      try {
        ports = definition.ports(node.config)
        instance = definition.create(node.config)
      }
      catch (error) {
        throw new MultimodalError('invalid-graph', `Node ${node.id} could not be prepared: ${errorMessage(error)}`, { cause: error })
      }

      const inputNames = new Set<string>()
      for (const port of ports.inputs) {
        if (inputNames.has(port.name))
          throw new MultimodalError('invalid-graph', `Node ${node.id} has duplicate input port ${port.name}.`)
        inputNames.add(port.name)
      }
      const outputNames = new Set<string>()
      for (const port of ports.outputs) {
        if (outputNames.has(port.name))
          throw new MultimodalError('invalid-graph', `Node ${node.id} has duplicate output port ${port.name}.`)
        if (port.delivery !== 'stream' && port.delivery !== 'result')
          throw new MultimodalError('invalid-graph', `Output port ${node.id}.${port.name} must be a stream or result.`)
        outputNames.add(port.name)
      }

      prepared.push({
        id: node.id,
        type: node.type,
        version: definition.version,
        ports,
        instance,
      })
    }
    return prepared
  }

  private validateTopology(spec: GraphSpec): void {
    if (spec.outputs.length === 0)
      throw new MultimodalError('invalid-graph', 'A graph must name at least one output.')

    const nodes = new Map(this.prepared.map(node => [node.id, node]))
    const incoming = new Map<string, number>()
    const outgoing = new Map<string, string[]>()
    for (const node of this.prepared) {
      incoming.set(node.id, 0)
      outgoing.set(node.id, [])
    }

    for (const edge of spec.edges) {
      const from = nodes.get(edge.from.node)
      const to = nodes.get(edge.to.node)
      if (!from || !to)
        throw new MultimodalError('invalid-graph', 'An edge refers to an unknown node.')
      const output = getPort(from.ports.outputs, edge.from.port)
      const input = getPort(to.ports.inputs, edge.to.port)
      if (!output || !input)
        throw new MultimodalError('invalid-graph', `An edge refers to an unknown port: ${from.id}.${edge.from.port} → ${to.id}.${edge.to.port}.`)
      if (output.delivery === 'result' && (edge.overflow === 'drop-oldest' || edge.overflow === 'drop-newest'))
        throw new MultimodalError('invalid-graph', `Result port ${from.id}.${edge.from.port} cannot drop values.`)
      if (!modesCompatible(output, input))
        throw new MultimodalError('invalid-graph', `Port mode mismatch: ${from.id}.${edge.from.port} → ${to.id}.${edge.to.port}.`)
      if (output.kind !== input.kind)
        throw new MultimodalError('invalid-graph', `Port kind mismatch: ${output.kind} → ${input.kind}.`)
      if (input.accepts) {
        if (!output.provides)
          throw new MultimodalError('invalid-graph', `Source requirement on ${to.id}.${input.name} cannot be checked because ${from.id}.${edge.from.port} provides no declaration.`)
        if (!sourceSatisfies(output.provides, input.accepts))
          throw new MultimodalError('invalid-graph', `Source ${from.id}.${edge.from.port} does not meet the requirement of ${to.id}.${input.name}.`)
      }
      const consumerKey = `${to.id}\0${input.name}`
      if (incoming.get(consumerKey) !== undefined)
        throw new MultimodalError('invalid-graph', `Input ${to.id}.${input.name} already has a producer.`)
      incoming.set(consumerKey, 1)
      outgoing.get(from.id)!.push(to.id)
    }
    for (const node of this.prepared) {
      for (const port of node.ports.inputs) {
        if (!port.optional && !incoming.has(`${node.id}\0${port.name}`))
          throw new MultimodalError('invalid-graph', `Required input ${node.id}.${port.name} has no producer.`)
      }
    }

    const indegree = new Map<string, number>()
    for (const node of this.prepared)
      indegree.set(node.id, 0)
    for (const edge of spec.edges)
      indegree.set(edge.to.node, (indegree.get(edge.to.node) ?? 0) + 1)
    const queue = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id)
    let visited = 0
    while (queue.length > 0) {
      const id = queue.shift()!
      visited++
      for (const next of outgoing.get(id) ?? []) {
        const degree = (indegree.get(next) ?? 0) - 1
        indegree.set(next, degree)
        if (degree === 0)
          queue.push(next)
      }
    }
    if (visited !== this.prepared.length)
      throw new MultimodalError('invalid-graph', 'A graph cannot contain a feedback loop.')

    const names = new Set<string>()
    for (const output of spec.outputs) {
      if (names.has(output.name))
        throw new MultimodalError('invalid-graph', `Duplicate output name: ${output.name}.`)
      names.add(output.name)
      const node = nodes.get(output.from.node)
      const port = node
        ? getPort(node.ports.outputs, output.from.port)
        : undefined
      if (!port)
        throw new MultimodalError('invalid-graph', `Output ${output.name} refers to an unknown port.`)
      if ((output.overflow === 'drop-oldest' || output.overflow === 'drop-newest') && port.delivery === 'result')
        throw new MultimodalError('invalid-graph', `Result output ${output.name} cannot drop values.`)
    }
  }

  private buildLinks(spec: GraphSpec, capacity: number): void {
    const inputChannels = new Map<string, Channel<unknown>>()
    for (const node of this.prepared) {
      this.destinationMap.set(node.id, [])
      this.channelsByNode.set(node.id, [])
      for (const port of node.ports.outputs) {
        const key = `${node.id}\0${port.name}`
        const destinations: Channel<unknown>[] = []

        for (const edge of spec.edges.filter(candidate => candidate.from.node === node.id && candidate.from.port === port.name)) {
          const channel = new Channel<unknown>(
            `${edge.from.node}.${edge.from.port} → ${edge.to.node}.${edge.to.port}`,
            capacity,
            edge.overflow ?? 'block',
            (value, policy) => {
              this.recordDrop(`${edge.from.node}.${edge.from.port} → ${edge.to.node}.${edge.to.port}`, policy, value)
            },
          )
          this.channels.add(channel)
          this.channelsByNode.get(node.id)!.push(channel)
          destinations.push(channel)
          inputChannels.set(`${edge.to.node}\0${edge.to.port}`, channel)
        }
        for (const output of spec.outputs.filter(candidate => candidate.from.node === node.id && candidate.from.port === port.name)) {
          if (this.outputByName.has(output.name))
            throw new MultimodalError('invalid-graph', `Duplicate output name: ${output.name}.`)
          const channel = createOutputChannel(
            output,
            port,
            capacity,
            (value, policy) => this.recordDrop(`output:${output.name}`, policy, value),
          )
          this.channels.add(channel)
          this.channelsByNode.get(node.id)!.push(channel)
          this.outputByName.set(output.name, {
            channel,
            spec: output,
            detach: () => channel.detach(),
            subscribed: false,
          })
          destinations.push(channel)
        }
        this.destinationMap.set(key, destinations)
      }
    }

    for (const node of this.prepared) {
      const inputs: Record<string, AsyncIterable<unknown>> = {}
      for (const port of node.ports.inputs) {
        const key = `${node.id}\0${port.name}`
        const channel = inputChannels.get(key)
        if (channel) {
          inputs[port.name] = channel
        }
        else {
          const empty = new Channel<unknown>('empty', 1, 'block', () => {})
          empty.close()
          inputs[port.name] = empty
        }
      }
      this.nodeInputs.set(node.id, inputs)
    }
  }

  private recordDrop(target: string, policy: 'drop-oldest' | 'drop-newest', value: unknown): void {
    this.droppedRanges.push({
      target,
      policy,
      span: spanOf(value),
    })
  }

  private setState(state: RunState): void {
    this.stateValue = state
  }

  open(name: string): AsyncIterable<unknown> {
    const output = this.outputByName.get(name)
    if (!output)
      throw new MultimodalError('not-found', `Unknown graph output: ${name}.`)
    if (output.subscribed)
      throw new MultimodalError('invalid-argument', `Graph output ${name} already has a consumer.`)
    output.subscribed = true
    this.hasSubscribed = true
    this.subscriptionCount++

    const channel = output.channel
    const run = this

    return {
      async* [Symbol.asyncIterator]() {
        try {
          while (true) {
            const next = await channel.next()
            if (next.done)
              break
            yield next.value
          }
        }
        finally {
          const early = channel.detach()
          run.subscriptionCount = Math.max(0, run.subscriptionCount - 1)
          if (early && run.hasSubscribed && run.subscriptionCount === 0 && run.stateValue !== 'ended')
            void run.stop()
        }
      },
    }
  }

  async result<T = unknown>(name: string): Promise<T> {
    const iterable = this.open(name)
    const iterator = iterable[Symbol.asyncIterator]()
    const next = await iterator.next()
    if (next.done)
      throw new MultimodalError('node-failed', `Output ${name} ended without a result.`)
    return next.value as T
  }

  start(): Promise<RunOutcome> {
    if (!this.started) {
      this.started = true
      void this.execute()
    }
    return this.outcome
  }

  async stop(): Promise<RunOutcome> {
    if (this.stateValue === 'ended')
      return this.outcome
    this.stopRequested = true
    if (!this.abortController.signal.aborted)
      this.abortController.abort(new MultimodalError('aborted', 'Run stopped.'))
    return this.outcome
  }

  private contextFor(node: PreparedNode): NodeContext {
    return {
      runId: this.id,
      signal: this.abortController.signal,
      emit: async (port, value) => {
        if (this.abortController.signal.aborted)
          throw new MultimodalError('aborted', 'Run is no longer accepting values.')
        const spec = getPort(node.ports.outputs, port)
        if (!spec)
          throw new MultimodalError('node-failed', `Node ${node.id} emitted undeclared port ${port}.`)
        const destinations = this.destinationMap.get(`${node.id}\0${port}`) ?? []
        for (const channel of destinations)
          await channel.push(value)
      },
    }
  }

  private async execute(): Promise<void> {
    const executions: Array<Promise<void>> = []
    try {
      if (this.abortController.signal.aborted) {
        this.finish({ status: 'stopped' })
        return
      }
      for (const node of this.prepared) {
        if (node.instance.open)
          await node.instance.open(this.contextFor(node))
      }
      if (this.abortController.signal.aborted) {
        this.finish({ status: 'stopped' })
        return
      }
      this.setState('running')

      for (const node of this.prepared) {
        const execution = (async () => {
          try {
            await node.instance.run(this.contextFor(node), this.nodeInputs.get(node.id) ?? {})
          }
          catch (error) {
            if (!this.stopRequested && !this.failure) {
              this.failure = {
                message: errorMessage(error),
                nodeId: node.id,
              }
            }
            if (!this.abortController.signal.aborted)
              this.abortController.abort(error)
            throw error
          }
          finally {
            for (const channel of this.channelsByNode.get(node.id) ?? [])
              channel.close()
          }
        })()
        executions.push(execution)
      }

      const results = await Promise.allSettled(executions)
      if (this.failure === undefined) {
        const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (rejected) {
          this.failure = {
            message: errorMessage(rejected.reason),
          }
        }
      }
    }
    catch (error) {
      if (!this.stopRequested && !this.failure) {
        this.failure = {
          message: errorMessage(error),
        }
      }
      if (!this.abortController.signal.aborted)
        this.abortController.abort(error)
    }
    finally {
      this.setState('finishing')
      if (this.stopRequested) {
        this.finish({ status: 'stopped' })
      }
      else if (this.failure) {
        this.finish({
          status: 'failed',
          message: this.failure.message,
          nodeId: this.failure.nodeId,
          code: 'node-failed',
        })
      }
      else {
        this.finish({ status: 'completed' })
      }
    }
  }

  private finish(outcome: RunOutcome): void {
    if (this.stateValue === 'ended')
      return
    for (const channel of this.channels)
      channel.close()
    this.setState('ended')
    this.outcomeResolve(outcome)
  }
}

export function createGraphRun(
  id: string,
  spec: GraphSpec,
  registry: GraphNodeRegistry,
  options?: GraphRunOptions,
): GraphRun {
  return new GraphRun(id, spec, registry, options)
}
