/**
 * One model file, streamed to disk.
 *
 * Two things make this worth its own module instead of a `route.fetch()`:
 *
 * - **It streams.** A text-to-motion checkpoint or a 1.5 GB weight shard would
 *   have to sit in memory whole before being written, and the largest shards are
 *   bigger than a comfortable Node heap.
 * - **It can go through a proxy.** Model downloads are part of a test run, and a
 *   machine behind a proxy (or on a network whose DNS answers for
 *   `huggingface.co` are wrong — Chromium resolves over DoH and succeeds while
 *   Node's `getaddrinfo` does not) can still warm the cache. `AIRI_E2E_PROXY`
 *   takes precedence over `HTTPS_PROXY`/`HTTP_PROXY`; with none set the download
 *   is direct, which is what a clean network wants.
 *
 * A partial download is never left where the cache would find it: bytes land in
 * `<file>.part` and are renamed only once complete. A killed run therefore costs
 * one download, not a permanently corrupt cache entry.
 */

import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { env } from 'node:process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { fetch, ProxyAgent } from 'undici'

export interface DownloadResult {
  bytes: number
  contentType: string
}

function proxyUrl(): string | undefined {
  return env.AIRI_E2E_PROXY || env.HTTPS_PROXY || env.HTTP_PROXY || undefined
}

let dispatcher: ProxyAgent | undefined
let dispatcherFor: string | undefined

function currentDispatcher(): ProxyAgent | undefined {
  const proxy = proxyUrl()
  if (!proxy)
    return undefined
  if (!dispatcher || dispatcherFor !== proxy) {
    dispatcher = new ProxyAgent(proxy)
    dispatcherFor = proxy
  }
  return dispatcher
}

/** Describe where a download will go, for a log line that does not leak auth. */
export function describeTransport(): string {
  const proxy = proxyUrl()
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
 * Download `url` to `file`.
 *
 * Throws on a non-2xx response, on an HTML body (a captive portal or an error
 * page served with 200 would otherwise be cached as a model), and on a write
 * failure. The caller decides what a failure means.
 */
export async function downloadToFile(url: string, file: string): Promise<DownloadResult> {
  await mkdir(dirname(file), { recursive: true })

  const response = await fetch(url, {
    // `identity` keeps a text file from arriving gzipped and being stored that
    // way: the cache is keyed by URL, not by encoding.
    headers: { 'accept-encoding': 'identity' },
    redirect: 'follow',
    dispatcher: currentDispatcher(),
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
