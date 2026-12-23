/**
 * The result of a provider, as an iterator — and the interface a provider answers.
 *
 * Every provider answers with the same thing: a stream of values whose last item is
 * marked `done`. A unary provider is a stream of one, a generator a stream of many,
 * a progressive provider a stream whose later values supersede earlier ones, a
 * measurer a stream that never marks `done`. What differs between them is what
 * the values *are* — the modality — not how they arrive.
 *
 * Failures are the iterator's own: `next()` rejects with an
 * `InferenceContractError` (which carries a behaviour and a cause), and `break`
 * calls `return()`, which is cancellation. There is no error variant in the
 * payload and no terminal item after the last value.
 */

import type { ModalityValue } from './artifacts'
import type { ContractResult, GenerateEvent, ProviderInvokeOptions, ProviderLifecycle } from './lifecycle'
import type { InferenceProviderManifest } from './manifest'
import type { Modality } from './taxonomy'

import { InferenceContractError, unwrapContractResult } from './lifecycle'

/** One item of a stream. */
export interface Progress<M extends Modality, V = ModalityValue[M]> {
  readonly value: V
  /**
   * Marks the final item.
   *
   * A unary provider yields exactly one item, with `true`; a continuous stream never
   * sets it. Nothing here enforces the pairing — a consumer that reads a
   * measurement decides for itself what an unmarked stream means.
   */
  readonly done: boolean
  /**
   * The session this item answers, when the call named one; echoed from
   * `ProviderInvokeOptions.session` so items of several sessions stay tellable apart.
   */
  readonly session?: string
}

/**
 * The iterator a provider returns.
 *
 * `break` in `for await` calls `return()`, so the provider's own `finally` releases
 * the GPU slot: stopping a stream needs no abort signal.
 */
export type ProviderStream<M extends Modality, V = ModalityValue[M]> = AsyncIterableIterator<Progress<M, V>>

/** One model the provider can serve, described without loading it. */
export interface ProviderModelDescriptor {
  /**
   * Provider-native id, stable across sessions and safe to persist.
   *
   * The same id is what a provider that loads weights takes in `activate({ model })`
   * and what a remote provider expects in the request, so a caller that pulled the
   * catalog never learns a quantization or a service-specific field name.
   */
  id: string
  /** Suggested human label; the UI owns the stored value and its translation. */
  label?: string
  /** Provider-native facts (quantization, platform, context length). Opaque to the host. */
  meta?: Readonly<Record<string, unknown>>
}

/**
 * One named choice that parameterizes a provider's output: a TTS voice, a motion
 * preset, a recognition language. Naming them lets UI list choices before the
 * provider is loaded; it is an enum of inputs, not of outputs.
 */
export interface ProviderSelectionDescriptor {
  /** Provider-native id, passed back verbatim to select it. */
  id: string
  /** Suggested human label; the UI owns the stored value and its translation. */
  label: string
  /** Optional grouping (language, family). */
  group?: string
}

/**
 * What a provider can offer, as it answers it.
 *
 * Pulled when a caller needs it, never declared in advance: a remote provider
 * cannot name its models before it has asked its service with a credential, and a
 * local one whose catalog ships with its weights can answer without loading them.
 */
export interface ProviderCatalog {
  models: ReadonlyArray<ProviderModelDescriptor>
  selections?: ReadonlyArray<ProviderSelectionDescriptor>
}

/**
 * What a provider is: a manifest and one way to run it.
 *
 * `kind` and `shape` stay on the manifest as data — the directory queries by them,
 * and `findProviders` narrows the value type from `writes` — but they no longer pick
 * a method: every kind answers `invoke`.
 *
 * Declared as a function property rather than a method: an interface of properties
 * is what a concrete provider extends, and a redeclared `manifest` narrows without
 * the two declarations having to be identical.
 */
export interface InferenceProvider<M extends Modality = Modality, In = unknown, V = ModalityValue[M]> extends ProviderLifecycle {
  readonly manifest: InferenceProviderManifest
  /**
   * Run one inference.
   *
   * Loads on demand. A load failure rejects the stream — `LOAD_FAILED`, or the
   * code the failure carries (`OOM`, `DEVICE_LOST`) — rather than yielding an
   * item, so there is one failure path for every stage.
   *
   * `options.profileId` says which configured instance to run, and it is not
   * optional: a provider with an endpoint and a credential has nothing to call
   * without one, and a provider with neither still has exactly one profile. A
   * profile the provider does not hold rejects with `PROFILE_UNKNOWN` before any
   * work starts.
   */
  invoke: (input: In, options: ProviderInvokeOptions) => ProviderStream<M, V>
  /**
   * What the provider can offer right now.
   *
   * Pulled, not declared: a remote provider cannot name its models before it has
   * asked its service with a credential, and a local one whose catalog ships with
   * its weights can answer without loading them. `meta` is where the provider puts
   * facts a caller must not have to know — a quantization locally, a context
   * length remotely.
   *
   * Nothing caches the answer: a caller that wants a fresh list asks again, and a
   * caller that does not need one never pays for it.
   *
   * Answers `ContractResult` rather than throwing because listing is not a stream
   * and shares `activate`'s failure shape: a refusal carries the behaviour and the
   * cause the caller branches on.
   */
  catalog?: () => Promise<ContractResult<ProviderCatalog>>
}

/**
 * A provider with its payload and its value erased.
 *
 * What the directory loads and holds: a registration is written once, before any
 * provider is chosen, so it cannot name a concrete input. The input is `never`
 * because the payload sits in a contravariant position — an
 * `InferenceProvider<'audio', KokoroConvertInput>` is assignable to
 * `InferenceProvider<Modality, never>` only if the parameter accepts everything —
 * and the registry never calls a provider with a payload through this type.
 */
export type ProviderRuntime = InferenceProvider<Modality, never, unknown>

/** The shape an adapter has: one call in, one stream out. */
export type Invoker<M extends Modality, In, V> = (input: In, options: ProviderInvokeOptions) => ProviderStream<M, V>

/**
 * Adapt a call that answers once into a one-item stream.
 *
 * This is the whole of what a converter or a decider has to write: the artifact is
 * the item, marked `done`. A failure rejects with the code it carries, because
 * `unwrapContractResult` is what keeps `CANCELLED` recognizable as `AbortError`.
 */
export function unary<M extends Modality, In, V>(
  run: (input: In, options?: ProviderInvokeOptions) => Promise<ContractResult<V>>,
): Invoker<M, In, V> {
  return async function* (input, options) {
    yield {
      value: unwrapContractResult(await run(input, options)),
      done: true,
    }
  }
}

/**
 * Adapt a text generator: each delta is an item, the joined text closes the stream.
 *
 * A consumer watching the answer appends items; a consumer that only wants the
 * answer reads the item marked `done` (which carries the whole text, so it never
 * has to reassemble). The generator's own `progress` events are not items — they
 * carry no text — so they are forwarded to the caller's `onProgress` instead.
 */
export function fromText<In>(
  run: (input: In, options?: ProviderInvokeOptions) => AsyncIterable<GenerateEvent<string>>,
): Invoker<'text', In, string> {
  return async function* (input, options) {
    for await (const event of run(input, options)) {
      if (event.type === 'progress') {
        options?.onProgress?.(event.progress)
      }
      else if (event.type === 'delta') {
        yield { value: event.text, done: false }
      }
      else if (event.type === 'result') {
        yield { value: event.value, done: true }
      }
      else if (event.type === 'error') {
        throw new InferenceContractError(event.error)
      }
    }
  }
}

/**
 * Adapt a generator whose artifact arrives whole, mapping it to its modality value.
 *
 * The pipeline's stages are not items either: they are forwarded to the caller's
 * `onProgress`, which is the one channel for "how far along is this". A
 * geometry-heavy producer (flowmdm's diffusion loop) therefore yields one item,
 * which is what its caller reads anyway.
 */
export function fromGenerate<M extends Modality, In, T, V = T>(
  run: (input: In, options?: ProviderInvokeOptions) => AsyncIterable<GenerateEvent<T>>,
  adapt?: (result: T) => V,
): Invoker<M, In, V> {
  return async function* (input, options) {
    for await (const event of run(input, options)) {
      if (event.type === 'progress') {
        options?.onProgress?.(event.progress)
      }
      else if (event.type === 'result') {
        const value: T | V = adapt
          ? adapt(event.value)
          : event.value
        yield {
          value: value as V,
          done: true,
        }
      }
      else if (event.type === 'error') {
        throw new InferenceContractError(event.error)
      }
    }
  }
}
