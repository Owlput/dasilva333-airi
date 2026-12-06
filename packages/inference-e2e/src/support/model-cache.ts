/**
 * Where the model bytes live between runs, and which hosts serve them.
 *
 * The path mapping itself is the SDK's (`@proj-airi/inference-sdk/node-model-cache`),
 * because the browser router here and the Node cache that transformers installs
 * have to agree on it: a file this router writes is a file the Node suites read.
 * What stays local is the part that belongs to a dev server — which hosts are
 * model assets, and the content type to answer with.
 *
 * `model-cache/` is gitignored: it is a cache, not a fixture.
 */

import { resolve } from 'node:path'

import { modelCachePath } from '@proj-airi/inference-sdk/node-model-cache'

export const MODEL_CACHE_DIR = resolve(import.meta.dirname, '..', '..', 'model-cache')

/**
 * Hosts whose bodies are model assets.
 *
 * `huggingface.co` serves the `resolve/` URL and redirects to `cdn-lfs*.hf.co`,
 * which serves the bytes; `cas-bridge.xethub.hf.co` appears for Xet-backed repos.
 * A redirect is followed by the downloader before it writes anything, so the
 * original `huggingface.co` URL is what ends up on disk.
 *
 * Two non-Hub hosts are here because two engines do not use the Hub:
 * `raw.githubusercontent.com` serves WebLLM's compiled `model_lib` wasm, and
 * `cdn.jsdelivr.net` serves tesseract's worker, core and language data — the
 * attention guard's `activate()` fails without it, so it is part of the cache.
 */
const MODEL_HOSTS = /^(?:(?:[a-z0-9-]+\.)*(?:huggingface\.co|hf\.co)|cdn\.jsdelivr\.net|raw\.githubusercontent\.com)$/

export function isModelUrl(url: URL): boolean {
  return MODEL_HOSTS.test(url.hostname)
}

/** Absolute path the body of `url` is cached at. */
export function cachePathFor(url: URL): string {
  return modelCachePath(MODEL_CACHE_DIR, url)
}

const CONTENT_TYPES: Record<string, string> = {
  '.bin': 'application/octet-stream',
  '.cact': 'application/octet-stream',
  '.csv': 'text/csv',
  '.data': 'application/octet-stream',
  '.gguf': 'application/octet-stream',
  '.gz': 'application/gzip',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.model': 'application/octet-stream',
  '.npy': 'application/octet-stream',
  '.onnx': 'application/octet-stream',
  '.prefab': 'application/octet-stream',
  '.safetensors': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
}

/**
 * The content type to answer with.
 *
 * It matters more than it looks: `@huggingface/transformers` decides whether a
 * response is a model or an error page by looking at it, and the wasm loader
 * refuses a module served as `application/octet-stream`.
 */
export function contentTypeFor(path: string): string {
  const lower = path.toLowerCase()
  const extension = lower.slice(lower.lastIndexOf('.'))
  return CONTENT_TYPES[extension] ?? 'application/octet-stream'
}
