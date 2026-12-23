/**
 * The southbound seam: a provider declares a contract, the SDK owns the worker.
 *
 * The northbound seam hides *which provider* from the application (`./provider-contract/registry.ts`).
 * This one hides *the worker* from the provider: a plugin never sees a `Worker`,
 * never calls `createContext`, and never names an Eventa event. It hands the SDK a
 * contract — the request/stream shapes both sides agree on, which
 * `@proj-airi/worker-sdk` already knows how to serve and consume — and calls
 * typed methods.
 *
 * Two halves, because a worker cannot be spawned from inside itself:
 *
 * - **Main thread** — {@link createProviderContractClient}. Binds the provider's own
 *   spawn (`new Worker(new URL('./worker.ts', import.meta.url), …)`, written by
 *   the provider) to a `WorkerClient` and returns typed operations. The provider
 *   knows its entry point; the app and the SDK do not.
 * - **Worker** — {@link serveInferenceProvider}. Wraps `serveWorker` with the
 *   connection the worker can actually open, so a plugin's worker file is a
 *   handler table and nothing else.
 *
 * Ownership is unchanged from the rest of the package: the SDK owns transport and
 * lifecycle mechanics, the provider owns its loop. Nothing here caches, schedules or
 * arbitrates — the GPU gate stays with whoever calls these.
 */

import type { RestartPolicy, WorkerClient } from '@proj-airi/worker-sdk/client'
import type { RuntimeOps, WorkerContract } from '@proj-airi/worker-sdk/contract'
import type { ClientTransport, ServeConnection } from '@proj-airi/worker-sdk/transport/types'

import { createWorkerClient } from '@proj-airi/worker-sdk/client'
import { serveWorker } from '@proj-airi/worker-sdk/serve'
import { createEventaClientTransport } from '@proj-airi/worker-sdk/transport/eventa-main'
import { createEventaServeConnection } from '@proj-airi/worker-sdk/transport/eventa-worker'

/** What {@link createProviderContractClient} needs to bind a worker to a contract. */
export type ProviderContractClientOptions<C extends WorkerContract> = {
  contract: C
  /**
   * Reconnect on death. Defaults to `worker-sdk`'s `0` — no restart — because a
   * `GpuWorkerHost` caller already supervises the worker. Raise it only for an
   * provider that owns its own lifecycle and has no host.
   */
  restart?: RestartPolicy
} & (
  | {
    /** The provider's own spawn, e.g. `() => new Worker(new URL('./worker.ts', import.meta.url))`. */
    createWorker: () => Worker
    transport?: undefined
  }
  | {
    /**
     * Replace the transport. Tests pass the in-memory one; production never does,
     * because the point of the seam is that the provider does not choose a transport.
     */
    transport: ClientTransport
    createWorker?: undefined
  }
)

/**
 * Bind a worker to a contract, on the main thread.
 *
 * The returned client is lazy: nothing spawns until the first call, and after a
 * fault the client is the one that knows. A caller that wants GPU arbitration and
 * restart policy keeps wrapping this in its own supervisor.
 */
export function createProviderContractClient<C extends WorkerContract>(
  options: ProviderContractClientOptions<C>,
): WorkerClient<C> {
  const { createWorker, contract, transport, restart } = options
  return createWorkerClient({
    contract,
    transport: transport ?? createEventaClientTransport({ createWorker }),
    restart,
  })
}

/** What {@link bindProviderContractClient} needs: the handle, not a way to make one. */
export interface BoundProviderClientOptions<C extends WorkerContract> {
  /** A worker someone else created and will replace. */
  worker: Worker
  contract: C
  /**
   * Refused when it asks for a respawn. Present only so the refusal is a typed
   * mistake rather than a silently ignored option.
   */
  restart?: RestartPolicy
}

/**
 * Bind the seam to a worker the caller already holds.
 *
 * This is how the seam composes with {@link GpuWorkerHost}, and it settles who
 * owns the `Worker` handle: **the host does**. The host keeps the handle because
 * `worker.onerror` is its crash detector and `worker.terminate()` is its kill
 * switch; handing `createRpc(worker)` a client bound to that same handle means
 * one spawn, one crash detector, one restart policy — the host's.
 *
 * Consequences worth knowing:
 *
 * - **No restart.** A bound client cannot respawn: the host owns spawn and calls
 *   `createRpc` again with a fresh worker after a crash. Asking for
 *   `restart.attempts > 0` throws, because two respawn policies on one handle
 *   means two workers and two copies of the model in VRAM.
 * - **Do not `close()` it.** The connection's `close()` terminates the worker,
 *   which belongs to the host; terminate through the host instead.
 * - **A crash is still observed twice** — the host's `onerror` restarts, and the
 *   transport's fault path rejects in-flight calls so nothing waits forever. Both
 *   are wanted; only one of them decides to spawn.
 */
export function bindProviderContractClient<C extends WorkerContract>(
  options: BoundProviderClientOptions<C>,
): WorkerClient<C> {
  const { worker, contract, restart } = options

  if ((restart?.attempts ?? 0) > 0) {
    throw new Error(
      '[inference-sdk] A bound provider client cannot restart: the handle belongs to whoever bound it. '
      + 'Let that owner spawn the replacement and re-bind with the new worker, or use createProviderContractClient.',
    )
  }

  return createWorkerClient({
    contract,
    transport: {
      // Reuse the real Eventa plumbing, but never spawn: the factory below hands
      // back the handle the caller already owns.
      connect: () => createEventaClientTransport({
        createWorker: () => worker,
      }).connect(),
    },
  })
}

/**
 * Serve a contract from inside the worker.
 *
 * The plugin's worker file becomes: declare the handlers, call this, end. No
 * `createContext`, no `defineInvokeHandler`, no `self.onmessage`, and no
 * knowledge of which transport the main thread chose.
 *
 * `connection` exists so a suite can serve on the in-memory connection and prove
 * the handlers without a thread; production omits it.
 */
export function serveInferenceProvider<C extends WorkerContract>(
  contract: C,
  ops: RuntimeOps<C>,
  connection: ServeConnection = createEventaServeConnection(),
): void {
  serveWorker({ contract, ops }, connection)
}
