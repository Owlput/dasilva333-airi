/**
 * The model cache on Node, and the one URL → path mapping both halves share.
 *
 * A local model is fetched by URL and kept on disk once. The browser half does
 * that by intercepting requests — the e2e harness routes `huggingface.co` onto a
 * directory — but a Node process has no request layer to intercept, so the same
 * directory is handed to the library as its own cache instead. Both halves key a
 * file by the URL that produced it, so they can share one tree: a file the
 * browser downloaded is a file Node reads, and a file Node fetched is one the
 * browser serves.
 *
 * Three pieces, one module, because they are one decision — where a model file
 * lives and how it gets there:
 *
 * - {@link modelCachePath} — URL → file path, query dropped. Hugging Face serves
 *   the same blob at `.../x.onnx` and `.../x.onnx?download=true`, and keeping
 *   those apart would double the cache for no reason.
 * - {@link createDiskModelCache} — a Web-Cache-shaped `match`/`put` over that
 *   directory, so any library that accepts a custom cache can use it.
 * - {@link downloadModelFile} — a streamed, proxy-aware download for the caller
 *   that wants to fill the cache before the library asks.
 *
 * The cache is a cache: `match` answers "not here" rather than throwing, and a
 * partial download is never left where `match` would find it.
 *
 * This lives beside the harness rather than in `@proj-airi/inference-sdk`. The
 * SDK says what a model store *is* (`cache-contract`) and what it can answer
 * (`cache-utils`); it does not transfer bytes. Fetching is I/O a host performs,
 * and the only host that performs it on Node is this lane — which also keeps
 * `undici` out of every browser bundle that imports the SDK.
 */

import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { ProxyAgent, fetch as undiciFetch } from 'undici'

/** One file the cache learned during this run. */
export interface ModelCacheRecord {
  /** `host/path`, the label both halves log. */
  file: string
  bytes: number
  ms: number
}

/** A model file store over a directory, keyed by the URL that produced it. */
export interface DiskModelCache {
  /** Answer a remote model URL from disk, or `undefined` for a miss. */
  match: (request: string) => Promise<Response | undefined>
  /** Keep the bytes of a response the library fetched. */
  put: (request: string, response: Response) => Promise<void>
  /** Files answered from disk, in the order they were asked for. */
  readonly hits: readonly string[]
  /** Files written during this run. */
  readonly recorded: ReadonlyArray<ModelCacheRecord>
}

/**
 * Where the body of `url` is cached under `root`.
 *
 * The layout is `<root>/<hostname>/<path>`, which is also what the browser
 * router serves at `/<hostname>/<path>` — the reason the two halves agree.
 */
export function modelCachePath(root: string, url: URL): string {
  const path = decodeURIComponent(url.pathname).replaceAll('\\', '/')
  return join(root, url.hostname, ...path.split('/').filter(Boolean))
}

/** `host/path`, the label the browser router and the Node cache both log. */
function labelFor(url: URL): string {
  return `${url.hostname}${url.pathname}`
}

export interface DiskModelCacheOptions {
  /** Directory that holds the cache. */
  root: string
  /** Called once per file written, for a run log. */
  onRecord?: (record: ModelCacheRecord) => void
}

/**
 * Open the disk cache at `root`.
 *
 * `match` is also called with a *local* path by libraries that probe their own
 * `localModelPath` first; those are not cache keys and fall through. The body is
 * returned as a stream: a caller that reads it with `arrayBuffer()` would buffer
 * a multi-gigabyte shard anyway, but the cache should not be what forces it.
 */
export function createDiskModelCache(options: DiskModelCacheOptions): DiskModelCache {
  const hits: string[] = []
  const recorded: ModelCacheRecord[] = []

  async function match(request: string): Promise<Response | undefined> {
    let url: URL
    try {
      url = new URL(request)
    }
    catch {
      return undefined
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      return undefined

    const path = modelCachePath(options.root, url)
    if (!existsSync(path))
      return undefined

    const { size } = await stat(path)
    hits.push(labelFor(url))
    return new Response(
      // `Readable.toWeb` is the same object the DOM `Response` accepts at run
      // time; only the declaration (node's stream/web vs the DOM lib) differs.
      Readable.toWeb(createReadStream(path)) as BodyInit,
      {
        headers: {
          'content-length': String(size),
        },
      },
    )
  }

  async function put(request: string, response: Response): Promise<void> {
    const url = new URL(request)
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      return

    const path = modelCachePath(options.root, url)
    await mkdir(dirname(path), { recursive: true })

    // A partial file is never left where the cache would find it: a killed run
    // costs one download, not a permanently truncated model.
    const partial = `${path}.part`
    const startedAt = Date.now()
    try {
      if (!response.body)
        throw new Error(`no body to cache for ${labelFor(url)}`)

      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(partial))

      const { size } = await stat(partial)
      await rename(partial, path)

      const record: ModelCacheRecord = {
        file: labelFor(url),
        bytes: size,
        ms: Date.now() - startedAt,
      }
      recorded.push(record)
      options.onRecord?.(record)
    }
    catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  }

  return { match, put, hits, recorded }
}

/**
 * The subset of `@huggingface/transformers`' `env` this module writes.
 *
 * Declared structurally on purpose: the SDK does not depend on the framework, and
 * this is a vocabulary it can share with anything that exposes the same knobs.
 */
export interface TransformersModelCacheEnvironment {
  useCustomCache?: boolean
  customCache?: unknown
  allowLocalModels?: boolean
  useFSCache?: boolean
  backends?: { onnx?: { logLevel?: 'verbose' | 'info' | 'warning' | 'error' | 'fatal' } }
}

/**
 * Point a transformers `env` at the disk cache.
 *
 * Three settings are load-bearing:
 *
 * - `useCustomCache` + `customCache` — the cache is consulted before the network.
 * - `allowLocalModels: false` — there is no `./models` directory beside a Node
 *   process; leaving it on logs a miss for every file before the remote branch.
 * - `useFSCache: false` — **NOTICE**: with it on, transformers' Node bundle asks
 *   for a model *path*, and its path branch accepts only a `FileResponse` from
 *   its own `FileCache` (which keys on `<model>/<file>`, a second layout beside
 *   this one). A custom cache answering a `Response` then fails with "Unable to
 *   get model file path or buffer". Off, the graph is handed to the runtime as a
 *   buffer, which both `onnxruntime-node` and the browser backends accept.
 */
export function configureTransformersModelCache(
  environment: TransformersModelCacheEnvironment,
  cache: DiskModelCache,
): void {
  environment.useCustomCache = true
  environment.customCache = cache
  environment.allowLocalModels = false
  environment.useFSCache = false

  // The level the workers set; a run that reports every graph optimization is
  // noise, and the cache log already says what was downloaded.
  if (environment.backends?.onnx)
    environment.backends.onnx.logLevel = 'error'
}

export interface DownloadOptions {
  /**
   * Proxy to download through.
   *
   * Model downloads are part of a run, and a machine behind a proxy — or one
   * whose DNS answers for `huggingface.co` are wrong while a browser's DoH
   * resolves them — can still warm the cache. Omitted, the download is direct.
   */
  proxy?: string
}

export interface DownloadResult {
  bytes: number
  contentType: string
}

let dispatcher: ProxyAgent | undefined
let dispatcherFor: string | undefined

function currentDispatcher(proxy: string | undefined): ProxyAgent | undefined {
  if (!proxy)
    return undefined
  if (!dispatcher || dispatcherFor !== proxy) {
    dispatcher = new ProxyAgent(proxy)
    dispatcherFor = proxy
  }
  return dispatcher
}

/** Where a download will go, for a log line that does not leak credentials. */
export function describeDownloadTransport(proxy?: string): string {
  if (!proxy)
    return 'direct'
  try {
    return `via ${new URL(proxy).host}`
  }
  catch {
    return 'via proxy'
  }
}

/**
 * Download `url` to `file`, streaming.
 *
 * Streaming is not an optimisation: the largest shards are bigger than a
 * comfortable heap, and the bytes have to land on disk either way. Bytes are
 * written to `<file>.part` and renamed only once complete, matching what
 * {@link createDiskModelCache}'s `put` does with bytes it did not fetch itself.
 *
 * Throws on a non-2xx response, on an HTML body (a captive portal or an error
 * page served with 200 would otherwise be cached as a model), and on a write
 * failure. The caller decides what a failure means.
 */
export async function downloadModelFile(
  url: string,
  file: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  await mkdir(dirname(file), { recursive: true })

  const response = await undiciFetch(url, {
    // `identity` keeps a text file from arriving gzipped and being stored that
    // way: the cache is keyed by URL, not by encoding.
    headers: { 'accept-encoding': 'identity' },
    redirect: 'follow',
    dispatcher: currentDispatcher(options.proxy),
  })

  if (!response.ok || !response.body)
    throw new Error(`HTTP ${response.status} from ${url}`)

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('text/html'))
    throw new Error(`HTML response from ${url}: the model file is not there`)

  const partial = `${file}.part`
  try {
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(partial))
    const { size } = await stat(partial)
    await rename(partial, file)
    return { bytes: size, contentType }
  }
  catch (error) {
    await rm(partial, { force: true })
    throw error
  }
}
