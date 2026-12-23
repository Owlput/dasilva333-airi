/**
 * The Node half of the inference runtime seam.
 *
 * `@proj-airi/onnx-runner` is the browser half: one pinned `onnxruntime-web`, its
 * wasm artifacts emitted by the application build, one environment configuration.
 * This is the other half, and it is a package of its own rather than a subpath of
 * that one, for three reasons:
 *
 * 1. **The dependency is a native addon.** `onnxruntime-node` ships platform
 *    binaries; a browser install must not carry them. A subpath would still be
 *    installed with the browser package, so the boundary has to be the package.
 * 2. **The runtime version is pinned separately.** `onnxruntime-node` also
 *    arrives transitively through `@huggingface/transformers`, at whatever
 *    version that resolves. This package pins what the engines see, so the pin is
 *    reviewable on its own and cannot drift with a framework upgrade.
 * 3. **A host binds it per build.** A browser bundle that could reach this entry
 *    would be broken by construction, so the choice is compile-time and explicit:
 *    a Node host aliases `@proj-airi/onnx-runner` to this package (see the
 *    `inference-e2e` Node lane) and every engine keeps importing the browser
 *    name, never learning which one answered. `@proj-airi/onnx-runner/node-device`
 *    already follows the same shape for the provider policy.
 *
 * Three things differ from the browser entry, and they are the whole surface:
 *
 * 1. **Execution providers.** A browser engine asks for `webgpu` or `wasm`;
 *    Node has neither. The names are therefore policies, not providers:
 *    `wasm`/`cpu` mean "the host's portable provider" and `webgpu`/`webnn` mean
 *    "the host's accelerated one". The host says what those are in
 *    {@link configureOrt}; by default both are `cpu`, and a `webgpu` request then
 *    resolves to `cpu` with a warning naming the substitution — an engine's own
 *    log line must not claim a GPU it never touched.
 * 2. **Model sources.** ORT-web accepts a URL and fetches it; ORT-node accepts a
 *    path or bytes. {@link resolveModelSource} fetches `http(s)` URLs through the
 *    host's `fetchModel` hook, so the host (not this package) decides whether a
 *    URL is a network call or a read from a warm disk cache — the same ownership
 *    the SDK's `nativeModelCache` gives storage on the browser side.
 * 3. **Artifacts.** There are none. `configureOrt()` here configures a policy,
 *    not `wasmPaths`, so the browser's `ORT_ARTIFACTS` is deliberately absent.
 *
 * NOTICE: the node pin is exact (`1.21.0`) while the web pin is `^1.24.2`. They
 * are already different runtimes with different graph optimisers — 1.24.2's WASM
 * provider refuses Whisper's merged decoder while 1.21.0's CPU provider creates
 * it — so a Node suite measures the *weights*, not the browser's EP behaviour. A
 * caret here would let the second runtime drift on its own, which is why it is
 * pinned and why the skew is written down instead of discovered.
 */

import { InferenceSession as NodeInferenceSession, Tensor } from 'onnxruntime-node'

/**
 * The options `onnxruntime-node` accepts for `create`.
 *
 * Derived from the class rather than imported by name: the package's
 * declarations re-export the session but not its options type, and reaching into
 * `onnxruntime-common` for it would be a second pin.
 */
export type NodeSessionOptions = NonNullable<Parameters<typeof NodeInferenceSession.create>[1]>

/**
 * The session type engines name in their own signatures.
 *
 * A `type` and a `const` may share a name, which is what lets an engine write
 * `ort.InferenceSession` for both the value it calls and the type it stores,
 * exactly as it does against the browser entry.
 */
export type InferenceSession = NodeInferenceSession

export { Tensor }

/** A provider as `onnxruntime-node` accepts it: a name, or a name plus options. */
export type NodeExecutionProvider = string | ({ name: string } & Record<string, unknown>)

/** Bytes, or a filesystem path, or such a URL. */
export type ModelSource = string | Uint8Array | ArrayBuffer

/** Resolves a remote model URL to bytes. The host owns storage; this owns nothing. */
export type ModelFetcher = (url: string) => Promise<Uint8Array>

export interface NodeOrtOptions {
  /**
   * The provider a `webgpu`/`webnn` request means on this host.
   *
   * Defaults to the portable provider, so a host that says nothing gets CPU and
   * a warning rather than a silent claim of acceleration.
   */
  accelerated?: NodeExecutionProvider
  /** The provider a `wasm`/`cpu` request means. Defaults to `cpu`. */
  portable?: NodeExecutionProvider
  /** How a remote model URL becomes bytes. Defaults to global `fetch`. */
  fetchModel?: ModelFetcher
}

interface NodeOrtPolicy {
  accelerated: NodeExecutionProvider
  portable: NodeExecutionProvider
  fetchModel: ModelFetcher
}

/**
 * Configuration accumulates until the first session is created.
 *
 * The browser entry's contract is "the first call wins", because ORT's wasm
 * environment cannot be re-applied. Here nothing is written into a runtime
 * environment up front, so the useful rule is the other one: an engine's
 * module-scope `configureOrt()` (several call it, with no arguments) must not lock
 * out the host's explicit policy, but configuration must stop changing once a
 * session exists. Explicit calls before that point win; calls after it are
 * ignored.
 */
const pending: Partial<NodeOrtPolicy> = {}
let frozen: NodeOrtPolicy | null = null
let warnedAboutAcceleration = false

/** Apply the host's policy. See the note above on ordering. */
export function configureOrt(options: NodeOrtOptions = {}): void {
  if (frozen)
    return

  if (options.accelerated !== undefined)
    pending.accelerated = options.accelerated
  if (options.portable !== undefined)
    pending.portable = options.portable
  if (options.fetchModel !== undefined)
    pending.fetchModel = options.fetchModel
}

/** The policy in force, frozen once a session exists. */
function policy(): NodeOrtPolicy {
  if (frozen)
    return frozen

  frozen = {
    accelerated: pending.accelerated ?? 'cpu',
    portable: pending.portable ?? 'cpu',
    fetchModel: pending.fetchModel ?? defaultFetchModel,
  }
  return frozen
}

/**
 * The provider list an engine's request means on this host.
 *
 * Pure, because this is the decision worth pinning: `['webgpu', 'wasm']` becomes
 * the host's accelerated provider then its portable one, duplicates collapse, and
 * a name this package does not recognise (`dml`, `cuda`) is passed through so a
 * host can name a provider directly.
 */
export function translateExecutionProviders(
  requested: readonly NodeExecutionProvider[] | undefined,
  target: { accelerated: NodeExecutionProvider, portable: NodeExecutionProvider } = { accelerated: 'cpu', portable: 'cpu' },
): NodeExecutionProvider[] {
  const translated = (requested?.length
    ? requested
    : ['cpu']).map((provider) => {
    switch (providerKey(provider)) {
      case 'webgpu':
      case 'webnn':
        return target.accelerated
      case 'wasm':
      case 'cpu':
        return target.portable
      default:
        return provider
    }
  })

  const seen = new Set<string>()
  return translated.filter((provider) => {
    const key = providerKey(provider)
    if (seen.has(key))
      return false
    seen.add(key)
    return true
  })
}

/** Whether an engine's request asks for acceleration the host may not have. */
function requestsAcceleration(requested: readonly NodeExecutionProvider[] | undefined): boolean {
  return (requested ?? []).some(provider => ['webgpu', 'webnn'].includes(providerKey(provider)))
}

/** One provider's name, which is also its identity for de-duplication. */
export function providerKey(provider: NodeExecutionProvider): string {
  return typeof provider === 'string'
    ? provider
    : provider.name
}

/** A provider as a log line, e.g. `cpu` or `dml:1`. */
export function describeProvider(provider: NodeExecutionProvider): string {
  if (typeof provider === 'string')
    return provider
  const deviceId = provider.deviceId
  return typeof deviceId === 'number'
    ? `${provider.name}:${deviceId}`
    : provider.name
}

/** What this host will run on, for a run log. */
export function describeNodeOrt(): string {
  const portable = pending.portable ?? 'cpu'
  const accelerated = pending.accelerated ?? 'cpu'
  return `node (portable: ${describeProvider(portable)}, accelerated: ${describeProvider(accelerated)})`
}

/**
 * Turn an engine's model source into something ORT-node can open.
 *
 * A remote URL goes through `fetchModel`, a local path and a byte buffer are
 * passed through untouched (ORT-node's own accepted inputs), and an `ArrayBuffer`
 * is viewed as bytes because that is the shape the runtime accepts.
 */
export async function resolveModelSource(
  source: ModelSource,
  fetchModel: ModelFetcher = defaultFetchModel,
): Promise<string | Uint8Array> {
  if (typeof source !== 'string') {
    return source instanceof Uint8Array
      ? source
      : new Uint8Array(source)
  }

  if (!/^https?:\/\//i.test(source))
    return source

  return fetchModel(source)
}

/**
 * The session factory, mirroring the browser entry's `InferenceSession.create`.
 *
 * Engines call this with the same two arguments and the same option shape, so
 * moving an engine's model stage onto this package is a binding change, not a
 * rewrite.
 */
// The type and the value are deliberately the same name: that is what makes this
// package drop-in for the browser entry, where `InferenceSession` is a class.
// eslint-disable-next-line ts/no-redeclare -- a value and a type may share a name
export const InferenceSession = {
  async create(
    source: ModelSource,
    options: NodeSessionOptions = {},
  ): Promise<NodeInferenceSession> {
    const active = policy()
    const { executionProviders, ...rest } = options
    const requested = executionProviders as readonly NodeExecutionProvider[] | undefined
    const providerTarget = translateExecutionProviders(requested, active)

    if (!warnedAboutAcceleration && requestsAcceleration(requested) && providerKey(active.accelerated) === providerKey(active.portable)) {
      warnedAboutAcceleration = true
      const asked = (requested ?? []).map(providerKey).filter(key => ['webgpu', 'webnn'].includes(key))
      console.warn(`[onnx-runner-node] this Node host has no accelerated provider configured: ${asked.map(key => `'${key}'`).join(', ')} resolved to '${describeProvider(active.portable)}'`)
    }

    const resolved = await resolveModelSource(source, active.fetchModel)
    const nodeOptions = {
      ...rest,
      executionProviders: providerTarget as NodeSessionOptions['executionProviders'],
    }

    // Two calls rather than one: the runtime's overloads do not accept a union of
    // a path and a buffer, which is exactly the distinction the source resolver
    // just made.
    return typeof resolved === 'string'
      ? NodeInferenceSession.create(resolved, nodeOptions)
      : NodeInferenceSession.create(resolved, nodeOptions)
  },
}

/**
 * Fetch a model file's bytes, through the host's fetcher.
 *
 * The browser entry (`@proj-airi/onnx-runner`) answers this with one request;
 * here it is whatever the host configured, which is how an engine that reads
 * bytes still lands on a warm disk cache. Exported so an engine never has to know
 * which of the two entries it got.
 */
export async function fetchModel(url: string): Promise<Uint8Array> {
  return await policy().fetchModel(url)
}

/** The default fetcher: one request, bytes back, a named error when it fails. */
async function defaultFetchModel(url: string): Promise<Uint8Array> {
  if (typeof fetch !== 'function')
    throw new TypeError(`[onnx-runner-node] no global fetch to download ${url}: pass fetchModel to configureOrt()`)

  const response = await fetch(url)
  if (!response.ok)
    throw new Error(`[onnx-runner-node] HTTP ${response.status} from ${url}`)

  return new Uint8Array(await response.arrayBuffer())
}
