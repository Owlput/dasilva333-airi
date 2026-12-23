/**
 * Needle 2 provider: a prompt or reasoning snippet in, one short piece of text out.
 *
 * A probe is best-effort inside a deadline, so `null` is an answer, not a failure. It runs a
 * 14 MB WASM asset in its own worker rather than `GpuWorkerHost`.
 */

import type {
  ContractResult,
  GenerateEvent,
  GenerateManifest,
  InferenceProvider,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '@proj-airi/inference-sdk/provider-contract'

import { getModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { fromGenerate, INFERENCE_PROVIDER_CONTRACT_VERSION, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/provider-contract'

/** Which probe to run. */
export type NeedleProbe = 'reaction' | 'pivot'

/**
 * The one asset this provider loads, and the key the host's `needle` model store answers for.
 */
export const NEEDLE_MODEL_ID = 'needle-2'

/** Whether this host's store already holds the checkpoint; the store is the host's. */
export async function isNeedleModelCached(): Promise<boolean> {
  try {
    return await getModelStore('needle')?.has(NEEDLE_MODEL_ID) ?? false
  }
  catch {
    return false
  }
}

/** What a probe reads: the prompt (or reasoning window) and how long the assistant will wait. */
export interface NeedleGenerateInput {
  probe: NeedleProbe
  text: string
  /** Deadline; the provider answers `null` rather than holding the turn. */
  budgetMs?: number
}

/** What Needle declares before any of its code runs. */
export const NEEDLE_PROVIDER_MANIFEST: GenerateManifest = {
  id: 'needle',
  kind: 'generate',
  name: 'Needle 2',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'text',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
}

/** Needle as the app sees it: the contract members plus the asset questions a UI asks. */
export interface NeedleProvider extends InferenceProvider<'text', NeedleGenerateInput> {
  /** Prepare the asset; a fallback prepare answers `{ ok: true }` with `details.wasm: false`. */
  activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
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

export function createNeedleProvider(): NeedleProvider {
  let isInitialized = false
  let isPreparingInternal = false
  let preparePromise: Promise<boolean> | null = null
  let activeProbes = 0
  let terminated = false
  // Settles an in-flight prepare when the worker itself fails, so pacing falls back
  // to the rule provider immediately instead of waiting out the 60 s download timeout.
  let onWorkerFailure: (() => void) | null = null

  // The residency host, GPU half unused: needle runs WASM in its own worker. It owns
  // spawn, the single `terminate()`, crash detection and restart backoff; the provider
  // keeps its own prepare/generate bookkeeping. TTL is off — the 14 MB asset has no
  // unload-weights op here, so evicting an idle worker would only cost a re-download.
  const host = createGpuWorkerHost({
    modelId: 'needle',
    createWorker: () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      // A terminated provider that is asked to work again is a fresh one: the host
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

  /** Prepare the asset, resolving whether the worker reached its WASM path; a failure falls back. */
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
      let timeoutId: ReturnType<typeof setTimeout> | undefined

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
        reject(new InferenceAbortError(typeof signal?.reason === 'string'
          ? signal.reason
          : undefined))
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
          console.warn('[NeedleProvider] Worker prepare error:', data.message)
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
        console.warn('[NeedleProvider] Prepare timed out, marking fallback ready')
        isInitialized = true
        cleanup()
        resolve(false)
      }, PREPARE_TIMEOUT_MS)
    })

    return preparePromise
  }

  async function activate(options?: ProviderActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    try {
      throwIfAborted(options?.signal)
      const progress = options?.onProgress
      const wasm = await prepare(
        progress
          ? ratio => progress({
            phase: 'download',
            percent: Math.round(ratio * 100),
          })
          : undefined,
        options?.signal,
      )
      return {
        ok: true,
        value: {
          details: { wasm, cached: await isNeedleModelCached() },
        },
      }
    }
    catch (error) {
      return {
        ok: false,
        error: toContractFailure(error, 'load'),
      }
    }
  }

  /** One `postMessage` probe with a deadline; every way a probe can miss answers `null`. */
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
      let timeoutId: ReturnType<typeof setTimeout> | undefined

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
    options?: ProviderInvokeOptions,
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
    manifest: NEEDLE_PROVIDER_MANIFEST,
    activate,
    // An abstention has no text, and the modality value is a string: the erased
    // boundary reads it as empty, which is why callers do `|| null`.
    invoke: fromGenerate<'text', NeedleGenerateInput, string | null, string>(generate, value => value ?? ''),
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

let sharedNeedleProvider: NeedleProvider | null = null

/** The process-wide Needle provider; the worker spawns on first use. */
export function getNeedleProvider(): NeedleProvider {
  sharedNeedleProvider ??= createNeedleProvider()
  return sharedNeedleProvider
}
