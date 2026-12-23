/**
 * What every provider shares, apart from the call itself.
 *
 * A concrete provider answers `invoke` (`./stream`); this file is the rest of the
 * contract: how a failure is carried instead of thrown, which options a call
 * accepts, and the lifecycle members that load, release and configure it. The kind
 * a provider declares (`manifest.kind`) survives as data — the directory queries
 * by it — but it no longer picks a second method for a consumer to learn.
 *
 * Configuration is here too: every call names a profile (`./profile`), and a
 * provider that offers more than one implements the three profile members below.
 *
 * The host owns everything else (`GpuWorkerHost` for lifecycle and resilience,
 * `runtime.ts` for worker URLs and status). A provider implements this and
 * nothing about how it is spawned.
 */

import type { ErrorBehavior, ErrorPayload, ProgressPayload } from '../protocol'
import type { ProviderProfileDescriptor, ProviderProfileId, ProviderProfileValues } from './profile'

import { errorMessageFrom } from '@moeru/std'

import { behaviorOf, classifyError, InferenceAbortError, InferenceTimeoutError } from '../protocol'

/**
 * Either a value or a coded failure.
 *
 * Provider calls do not throw across the boundary: a caller that must branch on
 * the failure — OOM means "offer a smaller model", device lost means "reload on
 * wasm", cancelled means "silence" — should not need a try/catch per provider.
 * The vocabulary is the wire's (`ErrorPayload`), so a worker error and a client
 * refusal speak the same codes.
 *
 * What a caller branches on is `behavior` (`retry` | `fallback` | `stop` |
 * `cancel`); `code` names the cause as free-form data, so a remote provider can
 * report `AUTH` or `HTTP_429` without the SDK growing an enum for it.
 *
 * NOTICE: an `invoke` does not answer this shape — it returns the stream of
 * `./stream`, whose failures are rejections carrying {@link InferenceContractError}.
 * This type stays because activation, unloading and the providers' own internals
 * still answer it, and because `toContractFailure` is how either side names a
 * failure with a code.
 */
export type ContractFailure = ErrorPayload

/** A value or one of the failure codes the wire already defines. */
export type ContractResult<T>
  = | { ok: true, value: T }
    | { ok: false, error: ContractFailure }

/**
 * A contract failure, thrown at a boundary whose own API cannot return a result.
 *
 * Most boundaries in AIRI can: a provider `fetch` returns a `Response`, a preload
 * task resolves or rejects. Neither can return `ContractResult`, so they throw —
 * and this carries the behaviour and the cause through the throw so the caller
 * still sees what the provider reported. It is also what `settle` (`./consume`) and
 * the adapters reject with, which is why the vocabulary survives a stream boundary.
 */
export class InferenceContractError extends Error {
  override readonly name = 'InferenceContractError'
  readonly code: string
  readonly behavior: ErrorBehavior
  /** Cause-specific facts, carried across the throw so a caller still sees them. */
  readonly details?: Readonly<Record<string, unknown>>

  constructor(failure: ContractFailure) {
    super(failure.message)
    this.code = failure.code
    this.behavior = failure.behavior
    this.details = failure.details
  }
}

/**
 * Unwrap a result, throwing the failure for callers that cannot return one.
 *
 * `CANCELLED` and `TIMEOUT` are re-thrown as the SDK's canonical errors rather
 * than as a generic contract error: downstream code recognizes cancellation by
 * `name === 'AbortError'` (silence the caption) and a wedge by
 * `name === 'TimeoutError'` (restart the worker), and unwrapping must not erase
 * that distinction on the way out.
 */
export function unwrapContractResult<T>(result: ContractResult<T>): T {
  if (result.ok)
    return result.value

  const { error } = result
  if (error.behavior === 'cancel')
    throw new InferenceAbortError(error.message)
  if (error.code === 'TIMEOUT')
    throw new InferenceTimeoutError(error.message)
  throw new InferenceContractError(error)
}

/**
 * Translate a thrown error into the failure shape the contract returns.
 *
 * A provider still throws internally — the Eventa stream rejects, the host rejects
 * on device loss, `throwIfAborted` throws — so every implementation needs this
 * same translation at its boundary. `phase` only chooses the fallback code when
 * the error carries none of its own (`OOM`, `DEVICE_LOST` and `TIMEOUT` win over
 * the phase hint), so a load failure does not report itself as an inference one.
 */
export function toContractFailure(
  error: unknown,
  phase: 'load' | 'inference' = 'inference',
): ContractFailure {
  // A failure that already crossed a contract boundary keeps its own vocabulary.
  // Re-classifying it by message would turn a forwarded `OOM` into a generic
  // inference failure — relevant to proxies, which rethrow what a leader reported.
  if (error instanceof InferenceContractError) {
    return {
      behavior: error.behavior,
      code: error.code,
      message: error.message,
      ...(error.details
        ? { details: error.details }
        : {}),
    }
  }

  // Cancellation is recognized by name, not only by class: `AbortSignal.reason`
  // is a DOMException named 'AbortError' whenever a signal is aborted without a
  // reason, and `throwIfAborted` rethrows that reason verbatim.
  const cancelled = error instanceof InferenceAbortError || (error as Error)?.name === 'AbortError'
  const code = cancelled
    ? 'CANCELLED'
    : error instanceof InferenceTimeoutError
      ? 'TIMEOUT'
      : classifyError(error, phase)
  return {
    behavior: behaviorOf(code),
    code,
    message: errorMessageFrom(error) ?? String(error),
  }
}

/**
 * One call a model made, as the provider hands it over to be run.
 *
 * The provider parses it off its service's wire; whoever can run the tool answers
 * with the text the model should see. It is the chat artifact's `ChatToolCall`,
 * named here because an invoke option may not import an artifact back.
 */
export interface ProviderToolCall {
  /** Provider id, or one the provider synthesized when the provider has none. */
  id: string
  name: string
  /** JSON-encoded arguments, exactly as the model produced them. */
  arguments: string
}

/** Shared options on every provider call. */
export interface ProviderInvokeOptions {
  /**
   * Which configured instance this call runs against.
   *
   * Required — see `./profile`. The provider resolves it against the profiles it
   * holds; an id it does not know fails the call with `PROFILE_UNKNOWN` before any
   * work starts, rather than running against whatever it happened to have last.
   */
  profileId: ProviderProfileId
  /**
   * Cancels the call. An aborted `invoke` ends its stream — or rejects, when the
   * provider had not yielded yet — and it does not throw a failure the caller must
   * classify: the stream's own rejection says `CANCELLED`. The provider releases its
   * GPU slot before settling either way.
   */
  signal?: AbortSignal
  /** Download / compile / warmup / inference progress, normalized to 0-100. */
  onProgress?: (progress: ProgressPayload) => void
  /**
   * The conversation this call belongs to, when the provider can keep one.
   *
   * Opaque to the SDK: the caller chooses the key and the provider keys its
   * continuity by it; absent is one call with no continuity. Items echo it
   * (`Progress.session`) so several sessions over one provider stay tellable apart.
   *
   * NOTICE: a call option, not a payload field — the payload is carried verbatim,
   * and adding a field would mean copying it, which loses what a class keeps in
   * internal slots (`ImageData`).
   */
  session?: string
  /**
   * Runs one tool call the model made, for a provider that keeps the turn's loop.
   *
   * The provider hands the call over as the model produced it and sends what comes
   * back as the tool's answer before asking again; a rejection fails the turn
   * before that request is made. Only a provider that loops calls it: one that
   * ends on the call never does, and one handed tools without an executor has no
   * way to answer them.
   */
  executeTool?: (call: ProviderToolCall) => Promise<string>
}

/**
 * What the host passes when it asks a provider to become ready.
 *
 * `model` is a `ProviderModelDescriptor.id` from the provider's own catalog, so the
 * caller selects from what the provider published and never has to know a
 * quantization or a device string.
 */
export interface ProviderActivationOptions {
  /**
   * Which configured instance is being loaded.
   *
   * Same rule as `invoke`: a load reads the same profile an invoke will, so a
   * provider whose device, dtype or model comes from configuration has one source.
   */
  profileId: ProviderProfileId
  /** `ProviderModelDescriptor.id`; absent asks for the provider's default model. */
  model?: string
  /** Cancels the load. A cancelled load resolves `{ ok: false }` with `CANCELLED`. */
  signal?: AbortSignal
  /** Download / compile / warmup progress, normalized to 0-100. */
  onProgress?: (progress: ProgressPayload) => void
}

/**
 * What activation settled on.
 *
 * `model` reports what is actually resident, which the provider may have changed
 * while loading (device fallback, WASM promotion, a quantized replacement). The
 * host keeps its own selection honest with it rather than assuming the request
 * was honoured verbatim.
 */
export interface ProviderActivationReport {
  model?: string
  /** Provider-native facts about the load (device, dtype, voices). Opaque to the host. */
  details?: Readonly<Record<string, unknown>>
}

/** The members every provider has, regardless of what it does. */
export interface ProviderLifecycle {
  /** Release the worker and its GPU allocation. Idempotent. */
  terminate: () => void
  /**
   * Load weights and become ready to serve `options.model`.
   *
   * Present on every provider that holds weights between calls — that is, every
   * `residency` but `perCall`, where the invoke builds and discards. Repeated
   * calls for the same model are a no-op; asking for another model replaces it.
   *
   * NOTICE: absent is legal for `perCall` providers (the invoke builds and
   * discards), for `alwaysOn` ones (started by their consumer), and for providers
   * whose first invoke *is* the activation and has nothing to select — FlowMDM
   * builds its ONNX session inside `invoke` and takes no model id.
   *
   * A remote provider is one of those `perCall` cases: there is no handshake
   * answering "usable right now". Its first call is the answer, and the failure's
   * behaviour says what to do with it.
   */
  activate?: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  /** Release weights without destroying the client; absent when `residency` is `perCall`. */
  unload?: () => Promise<ContractResult<void>>
  /**
   * The configured instances this provider holds.
   *
   * Absent means one: a provider with nothing to configure answers a single default
   * profile without implementing this, and its caller passes
   * `DEFAULT_PROVIDER_PROFILE_ID`. A provider that declares settings (`./settings`)
   * implements the three members below it, so a settings surface can list, write and
   * drop profiles without knowing storage.
   *
   * The values a profile holds are the provider's. This package hands them over on
   * `saveProfile` and never reads them back: `ProviderProfileDescriptor` is what a
   * list returns, so a credential never travels through a listing.
   */
  listProfiles?: () => Promise<ContractResult<ProviderProfileDescriptor[]>>
  /**
   * Store these values as the profile with this id.
   *
   * The caller mints the id and passes it, so the same minter that issues model and
   * profile ids elsewhere is the one source of identity; the provider treats it as an
   * opaque key and refuses a duplicate only when its own rules say so. The provider
   * validates against its declaration first — the values written are the values its
   * schema accepted, which is what makes a profile an instance of a schema.
   *
   * Where they are written is the provider's business: it was handed a
   * `ProviderStorage` (`./storage`) scoped to itself, and no other layer sees them.
   *
   * `displayName` is a label the schema does not have to describe; the provider keeps
   * it beside the values and reports it on the descriptor.
   */
  saveProfile?: (
    id: ProviderProfileId,
    values: ProviderProfileValues,
    options?: { displayName?: string },
  ) => Promise<ContractResult<ProviderProfileDescriptor>>
  /**
   * The values a form may pre-fill, for the profile with this id.
   *
   * The provider omits whatever its declaration marks `secret`, so a credential it
   * already holds is written blind: the form shows the other fields and sends the
   * secret back only when the user types a new one. A profile with nothing stored
   * under it — or an id the provider never wrote — is a failure, not an empty value.
   */
  readProfile?: (id: ProviderProfileId) => Promise<ContractResult<ProviderProfileValues>>
  /** Drop one profile; a profile an in-flight call still uses is the provider's call. */
  removeProfile?: (id: ProviderProfileId) => Promise<ContractResult<void>>
}

/**
 * One event from a generator-shaped provider's own producer.
 *
 * This is not a consumer's surface: `fromText` and `fromGenerate` (`./stream`)
 * turn it into the one `ProviderStream` every caller reads. It exists because
 * generation is rarely pull-driven — a worker posts a token, a channel delivers a
 * message, a pipeline stage logs its progress — so a provider's producer pushes,
 * and this is the vocabulary it pushes with:
 *
 * - `progress` carries no text and is not an artifact, so the adapters forward it
 *   to the caller's `onProgress` instead of yielding it;
 * - `delta` is one incremental piece, which `fromText` yields as an item;
 * - `result` closes the stream with the artifact, `done: true`;
 * - `error` exists because a stream has no return value to carry a failure: the
 *   adapters reject with it, so a caller sees the same `InferenceContractError` it
 *   would see from any other provider.
 */
export type GenerateEvent<TOut>
  = | { type: 'progress', progress: ProgressPayload }
    | { type: 'delta', text: string }
    | { type: 'error', error: ContractFailure }
    | { type: 'result', value: TOut }

/**
 * Bridge a push-style producer into the event stream a generator promises.
 *
 * Generation is rarely pull-driven: the worker posts a token, a channel delivers
 * a message, a pipeline stage logs its progress. Those producers push while a
 * promise runs, so a provider has to queue the pushes and wake the consumer —
 * this is that queue, once, instead of in every provider. `run` emits its own
 * `delta`/`progress` and resolves with the terminal artifact; a throw becomes
 * the terminal `error` event rather than escaping the stream.
 *
 * NOTICE: the producer keeps running if the consumer abandons the iteration
 * (`for await` + `break`). Hand the work a `signal` when it must stop.
 */
export function streamFromProducer<TOut>(
  run: (emit: (event: GenerateEvent<TOut>) => void) => Promise<TOut>,
): AsyncIterable<GenerateEvent<TOut>> {
  const queue: GenerateEvent<TOut>[] = []
  let notify: (() => void) | null = null
  let finished = false
  let failure: unknown = null

  // Waking through a local keeps the closure's narrowing out of it: `notify` is
  // assigned both here and in the generator body below.
  const wake = () => {
    const resume = notify
    notify = null
    resume?.()
  }

  const push = (event: GenerateEvent<TOut>) => {
    queue.push(event)
    wake()
  }

  const task = (async () => {
    try {
      push({ type: 'result', value: await run(push) })
    }
    catch (error) {
      failure = error
    }
    finally {
      finished = true
      wake()
    }
  })()

  async function* events(): AsyncIterable<GenerateEvent<TOut>> {
    while (true) {
      while (queue.length > 0)
        yield queue.shift()!
      if (finished)
        break
      await new Promise<void>((resolve) => {
        notify = resolve
      })
    }
    await task
    if (failure) {
      yield {
        type: 'error',
        error: toContractFailure(failure),
      }
    }
  }

  return events()
}
