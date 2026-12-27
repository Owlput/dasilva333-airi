import type { MediaHost } from '@proj-airi/multimodal-sdk'

import type {
  ContractFailure,
  InferenceProviderManifest,
  Modality,
  ProviderStream,
} from './provider-contract'

import {
  DEFAULT_PROVIDER_PROFILE_ID,
  InferenceContractError,
  resolveProvider,
  toContractFailure,
} from './provider-contract'

export interface VideoInferenceFrame {
  image: ImageData
  /** Source sample time in milliseconds. */
  timestamp: number
}

export interface InferenceSourceSession {
  values: AsyncIterable<VideoInferenceFrame>
  close: () => Promise<void> | void
}

/** Resolves only source ids owned by the multimodal SDK that supplies this adapter. */
export interface InferenceSourceResolver {
  openSource: (sourceId: string, options: { signal: AbortSignal }) => Promise<InferenceSourceSession>
}

export interface InferenceSourceRunRequest {
  providerId: string
  sourceId: string
  profileId?: string
}

export type InferenceRunPoll
  = | { kind: 'frame', sequence: number, value: unknown }
    | { kind: 'ended', reason: 'completed' | 'stopped' | 'failed', error?: ContractFailure }
    | { kind: 'timeout' }

export interface InferenceRunHandle {
  readonly runId: string
  readonly poll: (afterSequence: number, timeoutMs?: number) => Promise<InferenceRunPoll>
  readonly stop: () => Promise<void>
}

interface RunRecord {
  mailbox: RunMailbox
  abort: AbortController
  source: InferenceSourceSession
  loop: Promise<void>
  stopping: boolean
}

interface Waiter {
  afterSequence: number
  resolve: (result: InferenceRunPoll) => void
  timer?: ReturnType<typeof setTimeout>
}

/**
 * Latest-wins result mailbox. Polling is through request/reply transport, so a
 * slow caller receives the newest pose frame instead of growing a queue.
 */
class RunMailbox {
  private latest: { sequence: number, value: unknown } | undefined
  private ended: { reason: 'completed' | 'stopped' | 'failed', error?: ContractFailure } | undefined
  private sequence = 0
  private readonly waiters = new Set<Waiter>()

  push(value: unknown): void {
    if (this.ended)
      return
    this.latest = { sequence: ++this.sequence, value }
    this.notify()
  }

  end(reason: 'completed' | 'stopped' | 'failed', error?: ContractFailure): void {
    if (this.ended)
      return
    if (reason === 'stopped')
      this.latest = undefined
    this.ended = { reason, ...(error === undefined ? {} : { error }) }
    this.notify()
  }

  poll(afterSequence: number, timeoutMs?: number): Promise<InferenceRunPoll> {
    if (this.latest && this.latest.sequence > afterSequence)
      return Promise.resolve({ kind: 'frame', ...this.latest })
    if (this.ended)
      return Promise.resolve({ kind: 'ended', ...this.ended })
    if (timeoutMs === 0)
      return Promise.resolve({ kind: 'timeout' })

    return new Promise((resolve) => {
      const waiter: Waiter = { afterSequence, resolve }
      if (timeoutMs !== undefined) {
        waiter.timer = setTimeout(() => {
          this.waiters.delete(waiter)
          resolve({ kind: 'timeout' })
        }, timeoutMs)
      }
      this.waiters.add(waiter)
    })
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) {
      if (this.latest && this.latest.sequence > waiter.afterSequence) {
        this.waiters.delete(waiter)
        if (waiter.timer !== undefined)
          clearTimeout(waiter.timer)
        waiter.resolve({ kind: 'frame', ...this.latest })
        continue
      }
      if (this.ended) {
        this.waiters.delete(waiter)
        if (waiter.timer !== undefined)
          clearTimeout(waiter.timer)
        waiter.resolve({ kind: 'ended', ...this.ended })
      }
    }
  }
}

/**
 * Local source-backed runs. The local inference SDK and a remote inference SDK
 * use the same engine; only the request boundary differs.
 */
export class InferenceSourceRunService {
  private readonly runs = new Map<string, RunRecord>()
  private readonly handles = new Map<string, InferenceRunHandle>()
  private sequence = 0

  constructor(private readonly sourceResolver: InferenceSourceResolver | undefined) {}

  async start(request: InferenceSourceRunRequest): Promise<InferenceRunHandle> {
    if (!this.sourceResolver)
      throw new Error('The inference SDK has no source resolver for live inference runs.')
    if (!request.providerId || !request.sourceId)
      throw new Error('A source-backed inference run needs a provider id and a source id.')

    const provider = await resolveProvider(request.providerId)
    if (!provider.manifest.reads.includes('image'))
      throw new Error(`Provider "${request.providerId}" does not read image input.`)

    const profileId = request.profileId ?? DEFAULT_PROVIDER_PROFILE_ID
    const abort = new AbortController()

    if (provider.activate) {
      const activated = await provider.activate({ profileId, signal: abort.signal })
      if (!activated.ok)
        throw new InferenceContractError(activated.error)
    }

    const source = await this.sourceResolver.openSource(request.sourceId, { signal: abort.signal })
    const runId = `run-${++this.sequence}-${globalThis.crypto.randomUUID().slice(0, 8)}`
    const mailbox = new RunMailbox()

    const record: RunRecord = {
      mailbox,
      abort,
      source,
      stopping: false,
      loop: Promise.resolve(),
    }
    this.runs.set(runId, record)

    record.loop = (async () => {
      let failure: ContractFailure | undefined
      try {
        for await (const frame of source.values) {
          if (abort.signal.aborted || record.stopping)
            break
          const input = { image: frame.image, timestamp: frame.timestamp }
          const stream = provider.invoke(input as never, {
            profileId,
            session: runId,
            signal: abort.signal,
          }) as ProviderStream<Modality, unknown>
          for await (const item of stream) {
            if (record.stopping || abort.signal.aborted)
              break
            mailbox.push(item.value)
          }
        }
      }
      catch (error) {
        if (!record.stopping && !abort.signal.aborted)
          failure = toContractFailure(error)
      }
      finally {
        try {
          await source.close()
        }
        catch {
          // The source owner reports its own cleanup failure; it cannot undo the run result.
        }
        mailbox.end(record.stopping ? 'stopped' : failure ? 'failed' : 'completed', failure)
      }
    })()

    const handle: InferenceRunHandle = {
      runId,
      poll: (afterSequence, timeoutMs) => mailbox.poll(afterSequence, timeoutMs),
      stop: async () => {
        if (record.stopping)
          return
        record.stopping = true
        abort.abort()
        mailbox.end('stopped')
        try {
          await source.close()
        }
        catch {
          // Stopping a run is idempotent; keep cleanup best-effort.
        }
        await record.loop.catch(() => {})
        this.runs.delete(runId)
        this.handles.delete(runId)
      },
    }
    this.handles.set(runId, handle)
    return handle
  }

  getRun(runId: string): InferenceRunHandle | undefined {
    return this.handles.get(runId)
  }

  async dispose(): Promise<void> {
    const runs = [...this.runs.values()]
    this.runs.clear()
    this.handles.clear()
    await Promise.allSettled(runs.map(async (run) => {
      run.stopping = true
      run.abort.abort()
      run.mailbox.end('stopped')
      try {
        await run.source.close()
      }
      catch {
        // Dispose still waits for the loop; one source's cleanup cannot skip another.
      }
    }))
  }
}

export function createInferenceSourceResolverFromHost(host: MediaHost): InferenceSourceResolver {
  return {
    async openSource(sourceId, { signal }) {
      const source = host.getSource(sourceId)
      if (!source)
        throw new Error(`This multimodal host owns no live source "${sourceId}".`)
      const session = await source.open({ signal })
      return {
        values: session.values as AsyncIterable<VideoInferenceFrame>,
        close: () => session.close(),
      }
    },
  }
}

export interface SourceBackedInferenceRun<T = unknown> extends AsyncIterable<T> {
  readonly runId: string
  stop: () => Promise<void>
}

export function createLocalSourceRun<T>(handle: InferenceRunHandle): SourceBackedInferenceRun<T> {
  let finished = false
  const stop = async () => {
    if (finished)
      return
    finished = true
    await handle.stop()
  }

  return {
    runId: handle.runId,
    stop,
    async *[Symbol.asyncIterator]() {
      try {
        let sequence = 0
        while (true) {
          const result = await handle.poll(sequence)
          if (result.kind === 'timeout')
            continue
          if (result.kind === 'ended') {
            if (result.reason === 'failed' && result.error)
              throw new InferenceContractError(result.error)
            break
          }
          sequence = result.sequence
          yield result.value as T
        }
      }
      finally {
        await stop()
      }
    },
  }
}

export interface ProviderListing {
  id: string
  manifest: InferenceProviderManifest
  placement: 'local' | 'remote'
  instanceId?: string
}
