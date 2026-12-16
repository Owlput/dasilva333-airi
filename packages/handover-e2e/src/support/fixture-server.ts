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
 *   They are staged by `pnpm -F @proj-airi/handover-e2e assets` (workspace copies preferred,
 *   download once otherwise) and loaded from disk here; the browser then loads the core exactly
 *   like the app's `<script>` tag does.
 */

import { Buffer } from 'node:buffer'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, relative, resolve } from 'node:path'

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
  {
    // The app's OWN preset VRM (onboarding `preset-vrm-2`): a real VRoid Studio
    // export, ~27 MB, with textures — the mount lane renders THIS, not a toy.
    file: 'AvatarSample_B.vrm',
    locals: [
      'packages/stage-ui/src/assets/vrm/models/AvatarSample-B/AvatarSample_B.vrm',
      '.cache/vrm/models/AvatarSample-B/AvatarSample_B.vrm',
    ],
    url: 'https://dist.ayaka.moe/vrm-models/VRoid-Hub/AvatarSample-B/AvatarSample_B.vrm',
  },
]

const assetBuffers = new Map<string, Buffer>()

/** Where a staged asset lives: workspace copies first, then the gitignored download cache. */
function stagedPaths(asset: AssetSource): string[] {
  return [
    ...asset.locals.map(local => join(repo, local)),
    join(FIXTURES_DIR, asset.file),
  ]
}

/**
 * Stage-only load for the test run: read the assets into the server's memory, never touch the
 * network. A miss is a loud, immediate, actionable failure — downloading belongs to the
 * `assets` script (see global-setup.ts), and the suite accepts an un-staged asset as a hard
 * stop rather than a slow surprise.
 */
export async function loadFixtureAssets(): Promise<void> {
  const missing: string[] = []
  for (const asset of ASSETS) {
    let loaded = false
    for (const path of stagedPaths(asset)) {
      try {
        assetBuffers.set(asset.file, await readFile(path))
        loaded = true
        break
      }
      catch {
        // Next candidate.
      }
    }
    if (!loaded)
      missing.push(asset.file)
  }
  if (missing.length > 0)
    throw new Error(`[handover-e2e] fixture assets are not staged: ${missing.join(', ')} — run \`pnpm -F @proj-airi/handover-e2e assets\` first`)
}

/** The `assets` script's job: stage everything, downloading whatever the workspace lacks. */
export async function ensureLive2DFixtures(): Promise<void> {
  await mkdir(FIXTURES_DIR, { recursive: true })
  for (const asset of ASSETS) {
    const [first, ...rest] = stagedPaths(asset)
    let bytes: Buffer | undefined = await readFile(first).catch(() => undefined)
    let from = bytes ? first : undefined
    for (const path of rest) {
      if (bytes)
        break
      bytes = await readFile(path).catch(() => undefined)
      if (bytes)
        from = path
    }
    if (!bytes) {
      const target = join(FIXTURES_DIR, asset.file)
      const response = await fetch(asset.url)
      if (!response.ok)
        throw new Error(`[handover-e2e] could not download ${asset.url}: HTTP ${response.status}`)
      bytes = Buffer.from(await response.arrayBuffer())
      await writeFile(target, bytes)
      console.info(`[handover-e2e] ${asset.file}: downloaded ${(bytes.length / 1024).toFixed(0)} KB into .fixtures`)
    }
    else {
      console.info(`[handover-e2e] ${asset.file}: reused ${relative(repo, from!)}`)
    }
  }
}

// ---------------------------------------------------------------- plugin fixtures

/** One served plugin: what the listing reports and what the artifact routes answer. */
interface ServedPlugin {
  slug: string
  manifest: Record<string, unknown>
  /** Artifact path relative to the plugin root → JS text. */
  files: Record<string, string>
  /** Artifact answers are held this long before ending — the §5.2 byte-timeout fixture. */
  delayMs?: number
  /** Override the success `content-type`; used by the wrong-MIME refusal fixture. */
  mime?: string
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

// ---------------------------------------------------------------- extended fixtures
//
// The lifecycle suite's cast. They appear ONLY under `/api/plugins?full=1` so the
// existing served lane keeps its exact three-record listing; each one exists to make
// a platform fault path real in the browser (§4.5 invalid + collision, §5.2 byte
// timeout + wrong MIME, §5.2 unfulfilled-SDK, §7.2 disappearance).

// NOTICE: no backticks inside — this string IS template-literal source. The provider's
// `generate` is the plugin doing its actual job (a configured HTTP round trip carrying
// the config's key), which is what the lifecycle suite invokes after hand-off.
const ENTRY_EXTENDED = `const here = new URL('/v1', import.meta.url).href
export default {
  apiVersion: 1,
  id: 'ai.moeru.airi.e2e-extended',
  providers: [{
    id: 'e2e-extended-chat',
    name: 'Extended',
    tasks: ['chat'],
    createProvider(config) {
      const base = String(config.baseUrl || here).replace(/\\/+$/, '')
      return {
        async generate(prompt, options) {
          const stream = !!(options && options.stream)
          const response = await fetch(base + '/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + (config.apiKey || '') },
            body: JSON.stringify({ model: config.model || 'e2e-chat', messages: [{ role: 'user', content: prompt }], stream }),
          })
          if (!response.ok)
            throw new Error('completion failed: ' + response.status)
          if (!stream)
            return await response.json()
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let text = ''
          let chunks = 0
          for (;;) {
            const next = await reader.read()
            if (next.done)
              break
            buffer += decoder.decode(next.value, { stream: true })
            const blocks = buffer.split('\\n\\n')
            buffer = blocks.pop() || ''
            for (const block of blocks) {
              const data = block.replace(/^data: /, '')
              if (!data || data === '[DONE]')
                continue
              const parsed = JSON.parse(data)
              const delta = parsed.choices && parsed.choices[0] && parsed.choices[0].delta && parsed.choices[0].delta.content || ''
              if (delta) {
                text += delta
                chunks += 1
              }
            }
          }
          return { text, chunks, auth: response.headers.get('x-e2e-auth') }
        },
      }
    },
  }],
}
`

const ENTRY_EXTRA = `export default {
  apiVersion: 1,
  id: 'ai.moeru.airi.e2e-extra',
  providers: [{ id: 'e2e-extra-chat', name: 'Extra', tasks: ['chat'] }],
}
`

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

const EXTENDED: ServedPlugin[] = [
  {
    // The ordinary healthy served record for the lifecycle suite: enable, load,
    // hand off, then disappear from the listing (§7.2 sweep) and reappear fresh (§7.1).
    slug: 'e2e-extended',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-extended',
      name: 'e2e-extended',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTENDED },
  },
  {
    // §4.2: grammar failure on the CLIENT — the real host filters these server-side,
    // so serving one proves the platform does not trust the listing's validation.
    slug: 'e2e-invalid',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-invalid',
      name: 'e2e-invalid',
      version: 'not-semver',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTENDED },
  },
  {
    // §4.5: two slugs, one manifest id — both records quarantine as `invalid`.
    slug: 'e2e-collide-a',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-collide',
      name: 'e2e-collide-a',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTENDED },
  },
  {
    slug: 'e2e-collide-b',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-collide',
      name: 'e2e-collide-b',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTENDED },
  },
  {
    // §5.2: the bytes stall far past the suite's short `byteTimeoutMs` (2.5 s vs a 1 s
    // budget); the LOAD fails, the page survives. The gap is generous on purpose: a cold
    // dev-server transform of a healthy artifact must never be mistaken for the stall.
    slug: 'e2e-slow',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-slow',
      name: 'e2e-slow',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTENDED },
    delayMs: 2_500,
  },
  {
    // §5.5 rule 5 / E2E-2b: a module served under a non-JS MIME must fail `import()`,
    // not half-execute. `nosniff` is what makes Chromium honor the declared type.
    slug: 'e2e-wrongmime',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-wrongmime',
      name: 'e2e-wrongmime',
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTENDED },
    mime: 'application/octet-stream',
  },
  {
    // §5.2: declares a key nothing registers. The record loads, the known key hands
    // off, the unknown one reports `unfulfilled-SDK` — partial coverage is legal.
    slug: 'e2e-extra',
    manifest: manifest({
      id: 'ai.moeru.airi.e2e-extra',
      name: 'e2e-extra',
      sdkKeys: ['providers', 'ai.e2e.unknown-sdk'],
      entrypoints: { web: 'dist/index.js' },
    }),
    files: { 'dist/index.js': ENTRY_EXTRA },
  },
]

/**
 * §7.2 disappearance in a served tree is list membership (§5.3): toggling this set is
 * "the folder went away" / "it came back", without touching the other lanes' listings.
 */
const hidden = new Set<string>()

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
  const plugin = [
    ...PLUGINS,
    ...EXTENDED,
  ].find(item => item.slug === slug)
  const rel = tail.join('/')
  if (!plugin || !rel || !(rel in plugin.files)) {
    // The real host answers every refusal uniformly (apps/server `c.notFound()`).
    send(response, 404, Buffer.from('not found'), { 'content-type': 'text/plain' })
    return
  }
  const body = Buffer.from(plugin.files[rel], 'utf-8')
  const headers = {
    // The exact success headers of `apps/server`'s artifact route — except for the
    // fixture that opts out of the JS MIME on purpose (the wrong-MIME refusal).
    'content-type': plugin.mime ?? 'text/javascript; charset=utf-8',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  }
  if (!plugin.delayMs) {
    send(response, 200, body, headers)
    return
  }
  // NOTICE: the hit is logged at request time, the answer rides a timer — the byte
  // timeout fixture needs a stalled response, not a queued one, so `setTimeout`
  // (not awaited work) is the whole delay.
  setTimeout(send, plugin.delayMs, response, 200, body, headers)
}

function listing(url: URL): ServedPlugin[] {
  const full = url.searchParams.has('full')
  const pool = full
    ? [
        ...PLUGINS,
        ...EXTENDED,
      ]
    : [...PLUGINS]
  return pool.filter(plugin => !hidden.has(plugin.slug))
}

function json(response: import('node:http').ServerResponse, body: unknown): void {
  send(response, 200, JSON.stringify(body), { 'content-type': 'application/json', 'cache-control': 'no-store' })
}

// The OpenAI-compatible model list the REAL first-party definitions fetch: the
// `openai-compatible-audio-transcription` vendor's listModels runs `@xsai/model`
// against this shape, so a passing assertion means a production client factory
// made a production request against a production-looking endpoint.
const REMOTE_MODELS = {
  object: 'list',
  data: [
    { id: 'whisper-large-v3', object: 'model', owned_by: 'e2e-fixture' },
    { id: 'gpt-4o', object: 'model', owned_by: 'e2e-fixture' },
  ],
}

// The completion the endpoint answers. Both shapes the app's chat clients speak:
// the JSON body (`@xsai/generate-text`'s non-stream path) and an SSE stream
// (`generateTextStream` chunks), so an assertion on either proves the WHOLE
// installed-definition pipeline — factory, fetch, auth header, parsing — ran.
const COMPLETION_TEXT = 'owl put the avatar to sleep'
function completionBody(model: unknown, stream: boolean, auth = '') {
  if (!stream) {
    return JSON.stringify({
      id: 'chatcmpl-e2e',
      object: 'chat.completion',
      created: 1,
      model: typeof model === 'string'
        ? model
        : 'e2e-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: COMPLETION_TEXT },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
      // The header the plugin carried — proof the config's key reached the wire.
      e2e_auth: auth,
    })
  }
  const wordChunks = COMPLETION_TEXT.split(' ')
  const events = wordChunks.map((word, index) => JSON.stringify({
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    choices: [
      {
        index: 0,
        delta: {
          content: index === 0
            ? word
            : ` ${word}`,
        },
        finish_reason: null,
      },
    ],
  }))
  events.push(JSON.stringify({
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    choices: [
      { index: 0, delta: {}, finish_reason: 'stop' },
    ],
  }))
  return `${events.map(event => `data: ${event}\n\n`).join('')}data: [DONE]\n\n`
}

function unhideAll(): void {
  hidden.clear()
}

// Exported for the suites' teardown: every file that toggles membership returns the
// listing to the full truth before finishing, so file order cannot matter.
export { unhideAll }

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
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': '*',
      })
      return
    }
    if (url.pathname === '/api/plugins') {
      json(response, {
        // The apps/server listing shape, verbatim — with one deliberate cruelty for
        // the lifecycle suite: `?full=1` also lists the grammar-invalid record, which
        // the real host would have filtered. The platform must not trust the listing
        // (§5.2), and the base listing (no query) stays exactly the three records the
        // served lane asserts against.
        plugins: listing(url).map(({ slug, manifest: manifestBody }) => ({ slug, manifest: manifestBody })),
      })
      return
    }
    if (url.pathname === '/__hide' || url.pathname === '/__unhide') {
      const slug = url.searchParams.get('slug')
      if (!slug) {
        send(response, 400, Buffer.from('slug required'), { 'content-type': 'text/plain' })
        return
      }
      if (url.pathname === '/__hide')
        hidden.add(slug)
      else
        hidden.delete(slug)
      json(response, {
        hidden: [...hidden],
      })
      return
    }
    if (url.pathname === '/v1/models') {
      json(response, REMOTE_MODELS)
      return
    }
    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      // Prove the plugin's request carried WHAT it was configured with: the key the
      // consumer passed at `createProvider` time must arrive as the auth header.
      const auth = String(request.headers.authorization ?? '')
      const chunks: Buffer[] = []
      request.on('data', chunk => chunks.push(chunk))
      request.on('end', () => {
        let stream = false
        let model: unknown
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { stream?: boolean, model?: unknown }
          stream = body.stream === true
          model = body.model
        }
        catch {
          send(response, 400, Buffer.from('bad json'), { 'content-type': 'text/plain' })
          return
        }
        if (stream) {
          send(response, 200, Buffer.from(completionBody(model, true)), {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            'x-e2e-auth': auth,
            'access-control-expose-headers': 'x-e2e-auth',
          })
          return
        }
        // NOTICE: through `send`, not writeHead — `send` carries the CORS grant the
        // cross-origin plugin fetch needs to read the response at all.
        send(response, 200, Buffer.from(completionBody(model, false, auth)), {
          'content-type': 'application/json',
          'x-e2e-auth': auth,
          'access-control-expose-headers': 'x-e2e-auth',
        })
      })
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
    const asset = url.pathname.startsWith('/live2d/')
      ? assetBuffers.get(url.pathname.slice('/live2d/'.length))
      : undefined
    if (asset) {
      send(response, 200, asset, url.pathname.endsWith('.zip')
        ? { 'content-type': 'application/zip', 'cache-control': 'no-store' }
        : { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      return
    }
    const vrmAsset = url.pathname.startsWith('/vrm/')
      ? assetBuffers.get(url.pathname.slice('/vrm/'.length))
      : undefined
    if (vrmAsset) {
      send(response, 200, vrmAsset, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' })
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
