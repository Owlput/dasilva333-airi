/**
 * The fixture origin for the served-provider lane, and the Live2D asset store.
 *
 * This runs in the Vitest node process (global setup); the browser reaches it over REAL HTTP. Two
 * jobs, both about being real where the Node suites had to fake:
 *
 * - stage-web's served lane (plan §9 P5) is `fetch(listUrl)` plus a dynamic `import()` of an
 *   artifact URL — the two things a Node test cannot do faithfully. The listing and the artifacts
 *   here answer with the exact shape and headers `apps/server` does (its route contract:
 *   `plugins: [{slug, manifest}]`, `text/javascript; charset=utf-8`, `nosniff`, `no-cache`), so the
 *   real `createPluginsApiSource` runs its real transport against a real HTTP peer.
 * - the Live2D lane needs two large gitignored dev assets — the Cubism 4 core script and Hiyori.
 *   They are found on disk where the app's own cache puts them, downloaded once otherwise, and
 *   served from here; the browser then loads the core exactly like the app's `<script>` tag does.
 */

import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export { FIXTURE_ADDRESSES } from './fixtures'

const pkg = resolve(import.meta.dirname, '..', '..')
const repo = resolve(pkg, '..', '..')

/** Gitignored landing place for downloaded fixtures (`.gitignore` covers it). */
export const FIXTURES_DIR = join(pkg, '.fixtures')

// ---------------------------------------------------------------- Live2D assets

interface AssetSource {
  /** Served file name. */
  file: string
  /** Repo-relative copies that count as already-present. */
  locals: string[]
  /** Authoritative download, used only when no local copy exists. */
  url: string
}

const ASSETS: AssetSource[] = [
  {
    file: 'live2dcubismcore.min.js',
    locals: [
      'apps/stage-tamagotchi/src/renderer/public/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js',
      'apps/stage-web/.cache/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js',
    ],
    // The official Live2D CDN, the URL pixi-live2d-display's own docs name.
    url: 'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js',
  },
  {
    file: 'hiyori_free_zh.zip',
    locals: [
      'packages/stage-ui/src/assets/live2d/models/hiyori_free_zh.zip',
    ],
    // The exact URL the apps' vite configs download the model from.
    url: 'https://dist.ayaka.moe/live2d-models/hiyori_free_zh.zip',
  },
]

const assetBuffers = new Map<string, Buffer>()

export async function ensureLive2DFixtures(): Promise<void> {
  await mkdir(FIXTURES_DIR, { recursive: true })
  for (const asset of ASSETS) {
    let bytes: Buffer | undefined
    for (const local of asset.locals) {
      try {
        bytes = await readFile(join(repo, local))
        console.info(`[handover-e2e] ${asset.file}: reused ${local}`)
        break
      }
      catch {
        // Next candidate.
      }
    }
    if (!bytes) {
      const target = join(FIXTURES_DIR, asset.file)
      try {
        bytes = await readFile(target)
        console.info(`[handover-e2e] ${asset.file}: reused ${target}`)
      }
      catch {
        const response = await fetch(asset.url)
        if (!response.ok)
          throw new Error(`[handover-e2e] could not download ${asset.url}: HTTP ${response.status}`)
        bytes = Buffer.from(await response.arrayBuffer())
        await writeFile(target, bytes)
        console.info(`[handover-e2e] ${asset.file}: downloaded ${(bytes.length / 1024).toFixed(0)} KB into .fixtures`)
      }
    }
    assetBuffers.set(asset.file, bytes)
  }
}

// ---------------------------------------------------------------- plugin fixtures

/** One served plugin: what the listing reports and what the artifact routes answer. */
interface ServedPlugin {
  slug: string
  manifest: Record<string, unknown>
  /** Artifact path relative to the plugin root → JS text. */
  files: Record<string, string>
}

/**
 * The fixture plugin: a hand-written plain-ESM module shaped exactly like a `ProviderPlugin`
 * namespace (default export), because that is what third-party bytes must be. It imports a
 * sibling chunk — so the browser must assemble a real module graph over real HTTP — and its
 * provider definition makes a REAL fetch when called, proving the bytes actually execute in the
 * page rather than being introspected.
 */
const ENTRY_A = `import { TAG } from './lib/tag.js'

const origin = new URL('/', import.meta.url).href
globalThis.__airiE2EServedLoads = (globalThis.__airiE2EServedLoads ?? 0) + 1

const definition = {
  id: 'e2e-served-chat',
  name: \`Served \${TAG}\`,
  tasks: ['chat'],
  async echo (text) {
    const response = await fetch(\`\${origin}echo?text=\${encodeURIComponent(text)}\`)
    return await response.text()
  },
}

export default {
  apiVersion: 1,
  id: 'ai.moeru.airi.e2e-served',
  providers: [definition],
  install (host) {
    host.addService('streamInputTranscription', { e2e: TAG })
  },
}
`

const CHUNK_TAG = `export const TAG = 'from-chunk'\n`

const ENTRY_B = `export default {
  apiVersion: 1,
  id: 'ai.moeru.airi.e2e-duplicate',
  providers: [{ id: 'e2e-served-chat', name: 'Duplicate served', tasks: ['chat'] }],
}
`

const ENTRY_WEB_LESS = `export default { apiVersion: 1, id: 'ai.moeru.airi.e2e-webless', providers: [] }\n`

function manifest(over: Record<string, unknown>): Record<string, unknown> {
  return {
    apiVersion: 'v1',
    kind: 'manifest.plugin.airi.moeru.ai',
    name: 'fixture',
    version: '0.1.0',
    sdkKeys: ['providers'],
    ...over,
  }
}

const PLUGINS: ServedPlugin[] = [
  {
    slug: 'e2e-served',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-served',
      name: 'e2e-served',
      description: 'handover-e2e served provider fixture',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: {
      'dist/index.js': ENTRY_A,
      'dist/lib/tag.js': CHUNK_TAG,
    },
  },
  {
    slug: 'e2e-duplicate',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-duplicate',
      name: 'e2e-duplicate',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_B },
  },
  {
    // Grammar-valid, but ships no `web` entry: the client-side §4.1 fault path
    // (`resolveEntrypointPath` answers null, the record lists and faults at load).
    slug: 'e2e-webless',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-webless',
      name: 'e2e-webless',
      entrypoints: { electron: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_WEB_LESS },
  },
]

// ---------------------------------------------------------------- the server

const hits: string[] = []
let server: ReturnType<typeof createServer> | undefined
let baseUrl = ''

/**
 * The process-visible rendezvous: global setup runs in one node context, custom browser
 * commands execute in another (per-pool workers), so module state alone cannot carry the
 * ephemeral port across them. This file is written once the listener is bound.
 */
export const ORIGIN_FILE = join(FIXTURES_DIR, 'origin.json')

export function fixtureInfo(): { baseUrl: string } {
  if (!baseUrl)
    throw new Error('[handover-e2e] fixture server was not started — globalSetup must run first')
  return { baseUrl }
}

function send(response: import('node:http').ServerResponse, status: number, body: Buffer | string, headers: Record<string, string>): void {
  response.writeHead(status, {
    // The page lives on the vite origin; everything here is cross-origin by construction.
    'access-control-allow-origin': '*',
    ...headers,
  })
  response.end(body)
}

function servePlugin(response: import('node:http').ServerResponse, pathname: string): void {
  const rest = decodeURIComponent(pathname.slice('/api/plugins/'.length))
  const [slug, ...tail] = rest.split('/')
  const plugin = PLUGINS.find(item => item.slug === slug)
  const rel = tail.join('/')
  if (!plugin || !rel || !(rel in plugin.files)) {
    // The real host answers every refusal uniformly (apps/server `c.notFound()`).
    send(response, 404, Buffer.from('not found'), { 'content-type': 'text/plain' })
    return
  }
  // The exact success headers of `apps/server`'s artifact route: the MIME is
  // load-bearing (the browser refuses to import() a module served as octet-stream).
  send(response, 200, Buffer.from(plugin.files[rel], 'utf-8'), {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  })
}

export async function startFixtureServer(): Promise<void> {
  // Idempotent: browser mode may invoke global setup more than once in this process;
  // one origin, one hit log, and every command sees the same baseUrl.
  if (server)
    return
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    hits.push(`${request.method} ${url.pathname}`)

    if (request.method === 'OPTIONS') {
      send(response, 204, Buffer.alloc(0), {
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': '*',
      })
      return
    }
    if (url.pathname === '/api/plugins') {
      send(response, 200, JSON.stringify({
        // The apps/server listing shape, verbatim: only grammar-valid manifests are
        // served; the client re-checks grammar independently (§5.2) and does not trust it.
        plugins: PLUGINS.map(({ slug, manifest: manifestBody }) => ({ slug, manifest: manifestBody })),
      }), { 'content-type': 'application/json', 'cache-control': 'no-store' })
      return
    }
    if (url.pathname.startsWith('/api/plugins/')) {
      servePlugin(response, url.pathname)
      return
    }
    if (url.pathname === '/echo') {
      send(response, 200, `echo:${url.searchParams.get('text') ?? ''}`, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
      return
    }
    const asset = url.pathname.startsWith('/live2d/') ? assetBuffers.get(url.pathname.slice('/live2d/'.length)) : undefined
    if (asset) {
      send(response, 200, asset, url.pathname.endsWith('.zip')
        ? { 'content-type': 'application/zip', 'cache-control': 'no-store' }
        : { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      return
    }
    if (url.pathname === '/__hits') {
      send(response, 200, JSON.stringify(hits), { 'content-type': 'application/json', 'cache-control': 'no-store' })
      return
    }
    send(response, 404, Buffer.from('not found'), { 'content-type': 'text/plain' })
  })
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('[handover-e2e] fixture server did not bind a TCP port')
  baseUrl = `http://127.0.0.1:${address.port}`
  await writeFile(ORIGIN_FILE, JSON.stringify({ baseUrl }))
  console.info(`[handover-e2e] fixture server on ${baseUrl}`)
}

export async function readFixtureOrigin(): Promise<{ baseUrl: string }> {
  if (baseUrl)
    return { baseUrl }
  return JSON.parse(await readFile(ORIGIN_FILE, 'utf-8')) as { baseUrl: string }
}

export async function stopFixtureServer(): Promise<void> {
  const current = server
  server = undefined
  baseUrl = ''
  hits.length = 0
  if (current) {
    // Chromium holds keep-alive sockets; `close` alone waits for them and vitest
    // then kills the run at teardown ("close timed out after 10000ms").
    current.closeAllConnections()
    await new Promise<void>(done => current.close(() => done()))
  }
}
