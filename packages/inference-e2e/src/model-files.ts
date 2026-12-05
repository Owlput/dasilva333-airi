/**
 * The model the end-to-end suites run, and where its files come from.
 *
 * These are the same coordinates `@huggingface/transformers` resolves on its own:
 * `env.remoteHost` (https://huggingface.co) plus `env.remotePathTemplate`
 * (`{model}/resolve/{revision}/`). They are written down here because the suites
 * both *cache* those files (see `global-setup.ts` and `warm-model-cache.ts`) and
 * have to name them the way the library will ask for them — a different URL is a
 * cache miss, and the miss is silent: the load simply falls back to the network.
 */

/** The engine's model, so the suite exercises what the app actually ships. */
export const MODEL_ID = 'Xenova/bge-small-en-v1.5'

export const MODEL_REVISION = 'main'

/**
 * Every file the feature-extraction pipeline requests, in the order it asks.
 *
 * `onnx/model_quantized.onnx` is the default dtype for this pipeline and is 34 MB
 * of the total — it is also the file whose download the runtime paces at ~120 KB/s,
 * which is why the cache exists at all.
 */
export const MODEL_FILES = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_quantized.onnx',
] as const

/** The URL transformers will request, and therefore the Cache Storage key. */
export function huggingFaceUrl(file: string): string {
  return `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${file}`
}

/** The same file, served by the test dev server out of `model-cache/`. */
export function localModelUrl(file: string): string {
  return `/${file}`
}
