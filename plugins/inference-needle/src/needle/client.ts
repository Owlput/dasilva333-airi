/**
 * Needle 2 engine.
 *
 * Implements `GenerateEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * a prompt or a reasoning snippet in, one short piece of text out — a filler the
 * assistant can say while the real answer is still coming, or a pivot spotted in
 * its own reasoning. The kind is `generate` and not `decide` because the artifact
 * is free-form language: the worker answers `text`, there is no vocabulary to
 * pick from, and nothing checks the answer against a documented set. Its
 * rule-based fallback (candidate lines chosen by prompt hash) does emit from a
 * fixed list, but that is the degraded path, not the engine's promise.
 *
 * Two properties the contract has to carry:
 *
 * - **The artifact may be `null`.** Every probe is best-effort inside a deadline
 *   (TTFT for the filler, an interval tick for the pivot): a miss, an error or an
 *   un-prepared worker answers "nothing worth saying". That is a valid answer for
 *   a pacing probe, so it is a `result` of `null` rather than a failure — a caller
 *   that treated it as an error would turn a budget miss into a broken turn.
 * - **This engine is not on `GpuWorkerHost`.** It runs a 14 MB WASM asset in its
 *   own worker with a hand-rolled `postMessage` protocol, so there is no GPU slot
 *   to arbitrate and no device loss to survive. The contract does not require the
 *   host: it asks for `activate` and the kind's call.
 */

import type {
  ContractResult,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
  EngineStream,
  GenerateEngine,
  GenerateEvent,
  GenerateManifest,
} from '@proj-airi/inference-sdk/engine-contract'

import { getModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { fromGenerate, INFERENCE_ENGINE_CONTRACT_VERSION, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'

/** Which probe to run. */
export type NeedleProbe = 'reaction' | 'pivot'

/**
 * The one asset this engine loads, and the id its catalog publishes.
 *
 * It is also the key the host's `needle` model store answers for, so it is
 * written once here and never re-spelled at a call site.
 */
export const NEEDLE_MODEL_ID = 'needle-2'

/**
 * Whether this host's store already holds the Needle checkpoint.
 *
 * The store is the host's (`laya`, `needle`, `transformers` are all registered
 * downstream); this engine only names itself. No store registered — a Node test
 * lane, a host that never bound one — reads as "not cached".
 */
export async function isNeedleModelCached(): Promise<boolean> {
  try {
    return await getModelStore('needle')?.has(NEEDLE_MODEL_ID) ?? false
  }
  catch {
    return false
  }
}

/**
 * What a probe reads.
 *
 * `text` is the user prompt for `reaction` and the trailing reasoning window for
 * `pivot`; `budgetMs` is how long the assistant is willing to wait for it.
 */
export interface NeedleGenerateInput {
  probe: NeedleProbe
  text: string
  /** Deadline; the engine answers `null` rather than holding the turn. */
  budgetMs?: number
}

/** What Needle declares before any of its code runs. */
export const NEEDLE_ENGINE_MANIFEST: GenerateManifest = {
  id: 'needle',
  kind: 'generate',
  name: 'Needle 2',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'text',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-needle/needle/worker.ts' },
  // One bundled asset, so one model: publishing itself is the same statement a
  // multi-model engine makes, and a manifest without a catalog is not legal.
  catalog: {
    models: [{ id: NEEDLE_MODEL_ID, label: 'Needle 2 (bundled asset)' }],
  },
}

/** Needle as the app sees it: the contract members plus the asset questions a UI asks. */
export interface NeedleEngine extends GenerateEngine<NeedleGenerateInput, string | null> {
  /**
   * The same answer as `generate`, as the one stream every engine answers.
   *
   * Declared here rather than by extending `InferenceEngine`: a concrete engine
   * already extends its kind's interface, and the two `manifest` declarations are
   * not *identical*, which TypeScript refuses to merge.
   */
  invoke: (input: NeedleGenerateInput, options?: EngineInvokeOptions) => EngineStream<'text'>
  /**
   * Prepare the asset (`activate`).
   *
   * A fallback prepare still answers `{ ok: true }` — with `details.wasm: false`,
   * meaning the worker is running its rule-based path. Pacing must not stall
   * because a 14 MB asset could not download, which is why a degraded prepare is
   * success with a detail rather than a failure.
   */
  activate: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Whether the asset is in CacheStorage, without loading it. */
  isCached: () => Promise<boolean>
  /** Whether a prepare is in flight. */
  readonly isPreparing: boolean
  /** Lifecycle phase; a probe in flight is `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
}

const DEFAULT_REACTION_BUDGET_MS = 1200
const DEFAULT_PIVOT_BUDGET_MS = 2000
const PREPARE_TIMEOUT_MS = 60_000

function createRequestId(): string {
  return `needle-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function createNeedleEngine(): NeedleEngine {
  let isInitialized = false
  let isPreparingInternal = false
  let preparePromise: Promise<boolean> | null = null
  let activeProbes = 0
  let terminated = false
  // Settles an in-flight prepare when the worker itself fails, so pacing falls back
  // to the rule engine immediately instead of waiting out the 60 s download timeout.
  let onWorkerFailure: (() => void) | null = null

  // The residency host, GPU half unused: needle runs WASM in its own worker. It owns
  // spawn, the single `terminate()`, crash detection and restart backoff; the engine
  // keeps its own prepare/generate bookkeeping. TTL is off — the 14 MB asset has no
  // unload-weights op here, so evicting an idle worker would only cost a re-download.
  const host = createGpuWorkerHost({
    modelId: 'needle',
    createWorker: () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      // A terminated engine that is asked to work again is a fresh one: the host
      // discarded the worker, so the phase is idle again.
      terminated = false
      // A worker whose script fails to load reports only here — no `message` ever
      // arrives — so the pending prepare has to be settled from this listener.
      worker.addEventListener('error', () => {
        if (host.rpc?.worker !== worker)
          return
        onWorkerFailure?.()
        onWorkerFailure = null
        isInitialized = false
        isPreparingInternal = false
        preparePromise = null
      })
      return worker
    },
    createRpc: worker => ({ worker }),
    inactivityTtlMs: null,
    onTerminate: () => {
      terminated = true
      isInitialized = false
      isPreparingInternal = false
      preparePromise = null
    },
  })

  function ensureWorker(): Worker | null {
    // No Worker in this realm (Node, a test harness): the degraded path, unchanged.
    if (typeof Worker === 'undefined')
      return null
    return host.ensure().worker
  }

  /**
   * Prepare the asset, resolving whether the worker reached its WASM path.
   *
   * Never rejects for a download or compile failure: the worker's own fallback
   * is a working rule engine, and pacing prefers a filler from the rules to no
   * filler at all. It does reject for a caller abort, which is a decision, not a
   * failure to recover from.
   */
  async function prepare(onProgress?: (ratio: number) => void, signal?: AbortSignal): Promise<boolean> {
    throwIfAborted(signal)

    if (isInitialized) {
      onProgress?.(1.0)
      return true
    }

    if (preparePromise)
      return preparePromise

    const worker = ensureWorker()
    if (!worker) {
      isInitialized = true
      onProgress?.(1.0)
      return true
    }

    isPreparingInternal = true
    const requestId = createRequestId()

    preparePromise = new Promise<boolean>((resolve, reject) => {
      let timeoutId: any

      const cleanup = () => {
        if (timeoutId)
          clearTimeout(timeoutId)
        worker.removeEventListener('message', handler)
        signal?.removeEventListener('abort', onAbort)
        isPreparingInternal = false
        preparePromise = null
        onWorkerFailure = null
      }

      function onAbort() {
        cleanup()
        reject(new InferenceAbortError(typeof signal?.reason === 'string' ? signal.reason : undefined))
      }

      function handler(event: MessageEvent) {
        const data = event.data || {}
        if (data.requestId !== requestId)
          return

        if (data.type === 'progress') {
          if (typeof data.ratio === 'number') {
            onProgress?.(data.ratio)
          }
        }
        else if (data.type === 'ready') {
          isInitialized = true
          cleanup()
          onProgress?.(1.0)
          resolve(Boolean(data.ok))
        }
        else if (data.type === 'error') {
          console.warn('[NeedleEngine] Worker prepare error:', data.message)
          // Fallback to ready state so pacing doesn't stall
          isInitialized = true
          cleanup()
          resolve(false)
        }
      }

      signal?.addEventListener('abort', onAbort)
      worker.addEventListener('message', handler)

      // The worker died mid-prepare: answer as the rule-engine fallback, which is
      // the same answer a failed download gets, rather than stalling the turn.
      onWorkerFailure = () => {
        isInitialized = true
        cleanup()
        onProgress?.(1.0)
        resolve(false)
      }

      worker.postMessage({ type: 'prepare', requestId })

      // Safety timeout (e.g. 60s for download)
      timeoutId = setTimeout(() => {
        console.warn('[NeedleEngine] Prepare timed out, marking fallback ready')
        isInitialized = true
        cleanup()
        resolve(false)
      }, PREPARE_TIMEOUT_MS)
    })

    return preparePromise
  }

  async function activate(options?: EngineActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    try {
      throwIfAborted(options?.signal)
      const progress = options?.onProgress
      const wasm = await prepare(
        progress ? ratio => progress({ phase: 'download', percent: Math.round(ratio * 100) }) : undefined,
        options?.signal,
      )
      return {
        ok: true,
        value: { details: { wasm, cached: await isNeedleModelCached() } },
      }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  /**
   * One `postMessage` probe with a deadline.
   *
   * Answers `null` for every way a probe can miss — no worker, not prepared,
   * timeout, worker error, caller abort — because the caller is a pacing loop
   * that must not be held or broken by a probe it did not need.
   */
  function runTextProbe(
    message: (requestId: string) => Record<string, unknown>,
    budgetMs: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const worker = ensureWorker()
    if (!worker)
      return Promise.resolve(null)

    const requestId = createRequestId()
    activeProbes++

    return new Promise<string | null>((resolve) => {
      let timeoutId: any

      const cleanup = () => {
        if (timeoutId)
          clearTimeout(timeoutId)
        worker.removeEventListener('message', handler)
        signal?.removeEventListener('abort', onAbort)
        activeProbes--
      }

      function onAbort() {
        cleanup()
        resolve(null)
      }

      function handler(event: MessageEvent) {
        const data = event.data || {}
        if (data.requestId !== requestId)
          return

        if (data.type === 'response') {
          cleanup()
          resolve(data.text || null)
        }
        else if (data.type === 'error') {
          cleanup()
          resolve(null)
        }
      }

      worker.addEventListener('message', handler)
      signal?.addEventListener('abort', onAbort)
      worker.postMessage(message(requestId))

      timeoutId = setTimeout(() => {
        cleanup()
        resolve(null)
      }, budgetMs)
    })
  }

  function generate(
    input: NeedleGenerateInput,
    options?: EngineInvokeOptions,
  ): AsyncIterable<GenerateEvent<string | null>> {
    return streamFromProducer<string | null>(async () => {
      throwIfAborted(options?.signal)

      const text = input.text?.trim()
      if (!text)
        return null

      // The pivot probe needs enough reasoning to have a pivot in it; below this
      // the answer is a certain miss, and asking the worker wastes a tick.
      if (input.probe === 'pivot' && text.length < 15)
        return null

      // The filler probe is only worth asking once the worker is prepared: an
      // unprepared probe would start the 14 MB download inside an active turn.
      if (input.probe === 'reaction' && !isInitialized)
        return null

      return input.probe === 'reaction'
        ? await runTextProbe(
            requestId => ({ type: 'probe_initial_reaction', requestId, prompt: text }),
            input.budgetMs ?? DEFAULT_REACTION_BUDGET_MS,
            options?.signal,
          )
        : await runTextProbe(
            requestId => ({ type: 'probe_cot_pivot', requestId, snippet: text }),
            input.budgetMs ?? DEFAULT_PIVOT_BUDGET_MS,
            options?.signal,
          )
    })
  }

  function terminate(): void {
    host.terminate()
  }

  return {
    manifest: NEEDLE_ENGINE_MANIFEST,
    activate,
    // An abstention has no text, and the modality value is a string: the erased
    // boundary reads it as empty, and `generate` stays the way to see the null.
    invoke: fromGenerate<'text', NeedleGenerateInput, string | null, string>(generate, value => value ?? ''),
    generate,
    isCached: () => isNeedleModelCached(),
    terminate,
    get isPreparing() { return isPreparingInternal },
    get state() {
      if (terminated)
        return 'terminated'
      if (isPreparingInternal)
        return 'loading'
      if (activeProbes > 0)
        return 'running'
      return isInitialized ? 'ready' : 'idle'
    },
  }
}

let sharedNeedleEngine: NeedleEngine | null = null

/** The process-wide Needle engine; the worker spawns on first use. */
export function getNeedleEngine(): NeedleEngine {
  sharedNeedleEngine ??= createNeedleEngine()
  return sharedNeedleEngine
}
