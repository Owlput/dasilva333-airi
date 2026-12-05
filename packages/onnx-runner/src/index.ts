/**
 * The one entrypoint for onnxruntime-web.
 *
 * AIRI's ONNX models do not all sit in one package — the four custom-loop engines
 * live in `plugins/inference-onnxruntime`, seven more run through
 * `@huggingface/transformers`, and Kokoro reaches it through `kokoro-js`. What
 * they must share is the *runtime*: one pinned `onnxruntime-web`, one pair of
 * bundled wasm artifacts, one environment configuration. This package is that
 * place.
 *
 * Two rules make the pin hold:
 *
 * 1. **Nobody else imports `onnxruntime-web`.** `env`, `InferenceSession` and
 *    `Tensor` are re-exported here, so bumping the dependency is one line and
 *    auditing who uses it is one grep.
 * 2. **Nobody else writes a wasm URL.** {@link configureOrt} points the runtime at
 *    artifacts the bundler emitted from the same package, so the JavaScript and
 *    the `.wasm` cannot disagree.
 *
 * This is deliberately *not* part of `@proj-airi/inference-sdk`. The SDK manages
 * hardware resources and moves messages; it also serves online providers, so it
 * must not learn that ONNX exists. This package is the ONNX side of that line.
 */

export { configureOrt, ORT_ARTIFACTS } from './env'
export type { OrtHostEnvironment } from './threads'
export { MAX_WASM_THREADS, resolveThreadCount } from './threads'

/**
 * The runtime itself, so a consumer never adds `onnxruntime-web` to its own
 * dependencies. `InferenceSession`, `Tensor` and `env` are everything the engines
 * use; the `SessionOptions` type rides along with the class.
 */
export { env, InferenceSession, Tensor } from 'onnxruntime-web'
