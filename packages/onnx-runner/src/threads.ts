/**
 * How many WASM threads a worker may have.
 *
 * The threaded build spawns `pthreads` into a `SharedArrayBuffer`, so it needs
 * cross-origin isolation (COOP/COEP). Windows `file://` renderers report
 * `crossOriginIsolated === false` and hide the SAB, and forcing threads there
 * spawns workers into an unshareable heap — one thread is the only safe answer.
 *
 * Kept pure and separate from `./env` so it can be tested without loading
 * onnxruntime-web.
 */

/** What the host tells us about itself; read from globals by the caller. */
export interface OrtHostEnvironment {
  /** COOP/COEP satisfied — the precondition for `SharedArrayBuffer`. */
  crossOriginIsolated?: boolean
  /** `navigator.hardwareConcurrency`; defaults to 4 when unreported. */
  hardwareConcurrency?: number
}

/** Upper bound on threads: a browser tab rarely wins by asking for more. */
export const MAX_WASM_THREADS = 4

/** Thread count for `env.wasm.numThreads`; `1` disables the threading build. */
export function resolveThreadCount(host: OrtHostEnvironment = {}): number {
  const cores = host.hardwareConcurrency ?? 4
  // Only an explicit `false` disqualifies: a worker global may not carry the flag
  // at all, and treating "unknown" as "not isolated" would silently pin every
  // worker to one thread.
  if (host.crossOriginIsolated === false)
    return 1
  return Math.min(MAX_WASM_THREADS, Math.max(1, cores))
}
