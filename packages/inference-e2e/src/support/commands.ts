import type { BrowserCommandContext } from 'vitest/node'
/**
 * The disk cache, installed into the browser's network stack.
 *
 * A model file is fetched by a *worker*, sometimes by a third-party loader, and
 * every provider formats its URLs its own way. Rather than teach each provider where
 * a cache is — or seed five different cache APIs — this intercepts the browser's
 * own requests for `huggingface.co` (and its CDN, and the two other hosts two
 * providers use) and *redirects them* onto `model-cache/`, which the dev server
 * serves from disk:
 *
 * - a file the cache already has is served immediately;
 * - a file it does not have is downloaded once, written to disk, and served the
 *   same way — so the next run touches the network zero times.
 *
 * `route.fulfill` with a redirect, rather than fulfilling the body, is the
 * important choice. A fulfilled body crosses the CDP connection inside a single
 * message, and Chromium's pipe has a 100 MB budget: at ~90 MB the browser closes
 * the connection mid-load (`Too large read data is pending … max_buffer_size=
 * 104857600`), which reaches the test as a dead page and no provider error at all —
 * indistinguishable from a broken model. A redirect keeps the bytes in the
 * browser's own HTTP stack, where they stream.
 *
 * The router therefore *learns* the file list from the provider instead of
 * duplicating it. A cache that carries its own list of files drifts from the
 * provider, and the drift is silent: the provider simply stops hitting the cache.
 *
 * Playwright intercepts at the browser context, so worker requests are covered,
 * which `page.route` alone does not guarantee for every request type.
 */

import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { env } from 'node:process'

import { errorMessageFrom } from '@moeru/std'
import { defineBrowserCommand } from '@vitest/browser-playwright'

import { describeDownloadTransport, downloadModelFile } from './disk-model-cache'
import { cachePathFor, isModelUrl } from './model-cache'

/** Where preserved provider output lands: `packages/inference-e2e/artifacts/`, gitignored. */
const ARTIFACTS_DIR = resolve(import.meta.dirname, '..', '..', 'artifacts')

export interface CacheReport {
  /** Files answered from disk without touching the network. */
  hits: string[]
  /** Files downloaded once and written to the cache. */
  recorded: Array<{ file: string, bytes: number, ms: number }>
  /** The origin the dev server serves the cache from. */
  servedFrom: string
}

/**
 * Downloads in flight, keyed by cache path.
 *
 * Several providers ask for the same shard from more than one pipeline stage at
 * once. Two downloads for the same path write the same `.part` file and one of
 * them renames a truncated result into place — which then fails as an ONNX graph
 * error, looking exactly like a broken model.
 */
const inFlight = new Map<string, Promise<{ bytes: number }>>()

/**
 * Proxy for a model download, if the environment names one.
 *
 * `AIRI_E2E_PROXY` takes precedence over the conventional variables so a run can
 * target a proxy without exporting one for everything else.
 */
function modelProxy(): string | undefined {
  return env.AIRI_E2E_PROXY || env.HTTPS_PROXY || env.HTTP_PROXY || undefined
}

function downloadOnce(url: string, path: string): Promise<{ bytes: number }> {
  const existing = inFlight.get(path)
  if (existing)
    return existing
  const task = downloadModelFile(url, path, {
    proxy: modelProxy(),
  }).finally(() => inFlight.delete(path))
  inFlight.set(path, task)
  return task
}

/**
 * Install the cache router on the current page's context.
 *
 * Idempotent per page: `src/support/browser-setup.ts` calls it for every test
 * file, and Vitest gives each file its own page.
 */
export const installModelCache = defineBrowserCommand(async (context: BrowserCommandContext) => {
  const servedFrom = new URL(context.page.url()).origin
  const report: CacheReport = { hits: [], recorded: [], servedFrom }

  const localUrlFor = (url: URL) => `${servedFrom}/${url.hostname}${url.pathname}`

  /**
   * Answer a model request with a redirect onto the disk cache.
   *
   * Two headers are load-bearing. `location` is the redirect itself; the
   * dev server serves the file (see `publicDir`). `access-control-allow-origin`
   * is required *on the redirect*: the provider's `fetch` is a cross-origin CORS
   * request, and Chromium refuses to follow a cross-origin redirect that does
   * not carry it — the provider then reports a bare "Failed to fetch" and the
   * cache looks broken.
   */
  const redirectToCache = (url: URL) => ({
    status: 302,
    headers: {
      'location': localUrlFor(url),
      'access-control-allow-origin': '*',
    },
    body: '',
  })

  await context.context.route(
    url => isModelUrl(new URL(url)),
    async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const label = `${url.hostname}${url.pathname}`
      const cached = cachePathFor(url)

      if (existsSync(cached)) {
        report.hits.push(label)
        return route.fulfill(redirectToCache(url))
      }

      const startedAt = Date.now()
      try {
        // Node downloads, the browser is redirected: the download is streamed to
        // disk and can go through a proxy, which `route.fetch()` cannot.
        const { bytes } = await downloadOnce(url.href, cached)
        report.recorded.push({ file: label, bytes, ms: Date.now() - startedAt })
        console.info(`[inference-e2e] cached ${label} (${Math.round(bytes / 1024)} kB, ${Date.now() - startedAt} ms, ${describeDownloadTransport(modelProxy())})`)
        return route.fulfill(redirectToCache(url))
      }
      catch (error) {
        const message = errorMessageFrom(error) ?? (String(error))
        console.warn(`[inference-e2e] could not fetch or cache ${label}: ${message}`)
        return route.abort('failed')
      }
    },
  )

  return report
})

/**
 * One artifact the browser hands to Node to be written.
 *
 * The body crosses the command boundary base64-encoded because the transport is
 * JSON: a `Uint8Array` does not survive it, and `Array.from(bytes)` for a 2 MB WAV
 * would be a 20 MB array on the wire.
 */
export interface ArtifactWriteRequest {
  suite: string
  name: string
  extension: string
  base64: string
}

export interface ArtifactReceipt {
  path: string
  bytes: number
}

/**
 * Keep a path segment inside `artifacts/`.
 *
 * The suite and name come from test code rather than from a network peer, but a
 * name with a slash would silently create a directory, and this is the one place a
 * test can write anywhere on disk.
 */
function safeSegment(value: string): string {
  const cleaned = value.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '')
  return cleaned || 'artifact'
}

/**
 * Write one generated artifact under `artifacts/<suite>/<name>.<extension>`.
 *
 * Idempotent in the useful sense: a run overwrites the previous artifact of the
 * same name, so `artifacts/` always describes the latest run rather than growing a
 * history of near-identical WAVs.
 */
export const saveArtifact = defineBrowserCommand(async (
  _context: BrowserCommandContext,
  write: ArtifactWriteRequest,
): Promise<ArtifactReceipt> => {
  const directory = join(ARTIFACTS_DIR, safeSegment(write.suite))
  await mkdir(directory, { recursive: true })

  const bytes = Buffer.from(write.base64, 'base64')
  const file = join(directory, `${safeSegment(write.name)}.${safeSegment(write.extension)}`)
  await writeFile(file, bytes)
  return { path: file, bytes: bytes.byteLength }
})

/**
 * The command the browser side of the suite can call.
 *
 * Declared here rather than in a `.d.ts` so the augmentation travels with the
 * implementation: a command that exists on the Node side but not in this
 * interface is a compile error at the call site, which is the point.
 */
declare module 'vitest/browser' {
  interface BrowserCommands {
    installModelCache: () => Promise<CacheReport>
    saveArtifact: (write: ArtifactWriteRequest) => Promise<ArtifactReceipt>
  }
}
