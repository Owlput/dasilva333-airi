// Printing progress is this CLI's interface, and the DOM reads below run inside
// `page.evaluate`, where `innerText` is the rendered text a user would see.
/* eslint-disable no-console, node/prefer-global/buffer, node/prefer-global/process, unicorn/prefer-dom-node-text-content */
/**
 * Drive the real provider settings UI in a real browser through Playwright.
 *
 * - `src/host/*` mounts the shipped route pages, store and provider catalogue; no app
 *   shell or Electron main process, and nothing stubs a provider, store or request
 * - a loopback OpenAI-format model server drives `chat`; `speech` loads Kokoro from disk
 * - the network is closed except loopback; scenarios: `form`, `chat`, `speech`, `cache`
 * - run: `tsx scripts/tests/provider-ui-harness/run.mts [scenario]`
 * - screenshots and a machine-readable summary land in `tmp/provider-ui-e2e/`
 */
import type { Browser, BrowserContext, Page, Route } from 'playwright'

import type { HarnessApi, HarnessProvider } from './src/host/harness'

import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'
import { createServer as createViteServer } from 'vite'

import { cachePathFor, isModelUrl } from '../../../packages/inference-e2e/src/support/model-cache'

declare global {
  interface Window {
    __harness: HarnessApi
  }
}

const harnessDir = fileURLToPath(new URL('.', import.meta.url))
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const outputDir = resolve(repo, 'tmp', 'provider-ui-e2e')

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

interface Check {
  scenario: string
  name: string
  ok: boolean
  detail?: string
}

const checks: Check[] = []

/** Requests the harness itself refused, and the browser reporting them. */
const NETWORK_NOISE = /ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_BLOCKED|Failed to load resource|net::/

function check(scenario: string, name: string, ok: boolean, detail?: string): boolean {
  checks.push({ scenario, name, ok, detail })
  const marker = ok ? 'PASS' : 'FAIL'
  console.log(`  ${marker} ${name}${detail
    ? ` 鈥?${detail}`
    : ''}`)
  return ok
}

// ---------------------------------------------------------------------------
// A local model, served over loopback in the OpenAI wire format
// ---------------------------------------------------------------------------

export interface LocalModelServer {
  origin: string
  /** Every chat completion body the UI sent, in order. */
  chats: Array<Record<string, unknown>>
  modelListRequests: number
  close: () => Promise<void>
}

const LOCAL_MODEL_ID = 'local-tiny'
const LOCAL_MODEL_REPLY = 'The local model heard you.'

/**
 * A provider's smallest real peer: a model list and a streamed completion over HTTP,
 * cross-origin from the page. The reply is deterministic and the stream is chunked, so
 * the UI's streaming path runs.
 */
async function startLocalModelServer(): Promise<LocalModelServer> {
  const chats: Array<Record<string, unknown>> = []
  let modelListRequests = 0

  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')

    if (request.method === 'OPTIONS') {
      response.writeHead(204, cors)
      response.end()
      return
    }

    if (request.method === 'GET' && url.pathname === '/v1/models') {
      modelListRequests++
      response.writeHead(200, { ...cors, 'content-type': 'application/json' })
      response.end(JSON.stringify({
        object: 'list',
        data: [
          {
            id: LOCAL_MODEL_ID,
            object: 'model',
            created: 0,
            owned_by: 'harness',
          },
        ],
      }))
      return
    }

    if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
      let raw = ''
      request.on('data', (chunk) => {
        raw += chunk
      })
      request.on('end', () => {
        const body = raw
          ? JSON.parse(raw) as Record<string, unknown>
          : {}
        chats.push(body)

        if (body.stream) {
          response.writeHead(200, {
            ...cors,
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            'connection': 'keep-alive',
          })
          response.write(`data: ${JSON.stringify({
            id: 'harness-1',
            object: 'chat.completion.chunk',
            created: 0,
            model: body.model ?? LOCAL_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: LOCAL_MODEL_REPLY },
                finish_reason: null,
              },
            ],
          })}\n\n`)
          response.write('data: [DONE]\n\n')
          response.end()
          return
        }

        response.writeHead(200, { ...cors, 'content-type': 'application/json' })
        response.end(JSON.stringify({
          id: 'harness-1',
          object: 'chat.completion',
          created: 0,
          model: body.model ?? LOCAL_MODEL_ID,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: LOCAL_MODEL_REPLY },
              finish_reason: 'stop',
            },
          ],
        }))
      })
      return
    }

    response.writeHead(404, cors)
    response.end('not found')
  })

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  const port = typeof address === 'object' && address
    ? address.port
    : 0

  return {
    origin: `http://127.0.0.1:${port}`,
    chats,
    get modelListRequests() {
      return modelListRequests
    },
    close: () => new Promise<void>((resolveClose) => {
      server.close(() => resolveClose())
    }),
  }
}

// ---------------------------------------------------------------------------
// Browser + host
// ---------------------------------------------------------------------------

interface Host {
  origin: string
  browser: Browser
  context: BrowserContext
  close: () => Promise<void>
}

function isLoopback(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

/**
 * Close the browser's network to everything but this machine. Registered before the
 * model route so the model route still wins: Playwright checks handlers newest-first.
 */
async function blockExternalNetwork(context: BrowserContext, blocked: string[]): Promise<void> {
  await context.route('**/*', (route: Route) => {
    const url = new URL(route.request().url())
    if (isLoopback(url) || url.protocol === 'data:' || url.protocol === 'blob:')
      return route.continue()
    blocked.push(url.href)
    return route.abort('internetdisconnected')
  })
}

/**
 * Answer every model-file request from the on-disk cache. Redirects instead of fulfilling:
 * a 90 MB weights file over the CDP pipe hits Chromium's 100 MB message budget and kills
 * the page; redirected, the bytes stay in the browser's HTTP stack.
 */
async function routeModelsToDisk(context: BrowserContext, hostOrigin: string, misses: string[]): Promise<void> {
  await context.route(
    (url) => {
      try {
        return isModelUrl(url)
      }
      catch {
        return false
      }
    },
    async (route) => {
      const url = new URL(route.request().url())
      const cached = cachePathFor(url)
      if (!existsSync(cached)) {
        misses.push(url.href)
        console.log(`  [model-cache] missing ${url.href}`)
        return route.abort('failed')
      }
      return route.fulfill({
        status: 302,
        headers: {
          'location': `${hostOrigin}/${url.hostname}${url.pathname}`,
          'access-control-allow-origin': '*',
        },
        body: '',
      })
    },
  )
}

async function startHost(): Promise<Host> {
  const vite = await createViteServer({
    configFile: resolve(harnessDir, 'vite.config.mts'),
    mode: 'development',
    server: { port: 5273, strictPort: false },
  })
  await vite.listen()
  const origin = vite.resolvedUrls?.local?.[0]?.replace(/\/$/, '')
  if (!origin)
    throw new Error('the harness dev server did not report a URL')

  const browser = await chromium.launch({
    headless: true,
    args: [
      // No GPU: engines take their real WASM path.
      '--disable-gpu',
      '--unlimited-storage',
      // The playground calls `audio.play()` without a user gesture of its own.
      '--autoplay-policy=no-user-gesture-required',
    ],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  })

  return {
    origin,
    browser,
    context,
    close: async () => {
      // Bound close so a page still waiting on a model cannot hang shutdown.
      await Promise.race([
        context.close(),
        new Promise(resolveTimeout => setTimeout(resolveTimeout, 10_000)),
      ])
      await Promise.race([
        browser.close(),
        new Promise(resolveTimeout => setTimeout(resolveTimeout, 10_000)),
      ])
      await vite.close()
    },
  }
}

interface OpenOptions {
  providerId: string
  category?: string
  seed?: Record<string, Record<string, unknown>>
}

function urlFor(host: Host, options: OpenOptions): string {
  const query = new URLSearchParams({ providerId: options.providerId })
  if (options.category)
    query.set('category', options.category)
  if (options.seed)
    query.set('seed', JSON.stringify(options.seed))
  return `${host.origin}/?${query.toString()}`
}

/** Navigate one page to another provider, and wait for its host to be ready. */
async function navigate(page: Page, host: Host, options: OpenOptions): Promise<HarnessApi> {
  const url = urlFor(host, options)
  let lastError: unknown
  // Vite's dependency optimizer reloads the page once when the import set changes;
  // a load landing on that reload is retried rather than failing the run.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`  [navigate] ${options.providerId} (attempt ${attempt})`)
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(
        () => Boolean(window.__harness?.ready),
        null,
        { timeout: 45_000 },
      )
      console.log(`  [navigate] ${options.providerId} ready`)
      return await page.evaluate(() => window.__harness)
    }
    catch (error) {
      lastError = error
      console.log(`  [navigate] ${options.providerId} attempt ${attempt} failed: ${error instanceof Error
        ? error.message.split('\n')[0]
        : String(error)}`)
      await page.waitForTimeout(500)
    }
  }
  throw lastError
}

/** Report what the page itself said, for when a load fails before it is ready. */
function watchPage(page: Page): void {
  page.on('pageerror', error => console.log(`  [pageerror] ${error.message}`))
  page.on('console', (message) => {
    const text = message.text()
    // The harness closes the network, so the resulting failures are its own noise.
    if (NETWORK_NOISE.test(text))
      return
    if (message.type() === 'error' || process.env.HARNESS_VERBOSE)
      console.log(`  [page:${message.type()}] ${text.slice(0, 400)}`)
  })
  // Request failures are the usual reason a local synthesis stalls silently.
  page.on('requestfailed', (request) => {
    if (process.env.HARNESS_VERBOSE)
      console.log(`  [request-failed] ${request.url().slice(0, 200)} ${request.failure()?.errorText ?? ''}`)
  })
}

async function openProviderPage(host: Host, options: OpenOptions): Promise<{ page: Page, harness: HarnessApi, close: () => Promise<void> }> {
  const page = await host.context.newPage()
  watchPage(page)
  const harness = await navigate(page, host, options)
  return {
    page,
    harness,
    close: () => page.close(),
  }
}

function screenshot(page: Page, name: string): Promise<Buffer> {
  return page.screenshot({
    path: resolve(outputDir, `${name}.png`),
    fullPage: true,
  })
}

// ---------------------------------------------------------------------------
// Scenario: every provider's form, drawn from its declaration
// ---------------------------------------------------------------------------

/**
 * Every declared variable appears as a labelled control whose label resolves to real
 * copy. One page is reused for the sweep: settings pages are not stateful across
 * navigations, since the catalogue and store are rebuilt on every load.
 */
async function formScenario(host: Host, offline: { blocked: string[] }): Promise<void> {
  console.log('\n[form] every declared field is drawn, labelled and translated')
  const page = await host.context.newPage()
  watchPage(page)
  const first = await navigate(page, host, { providerId: 'openai-compatible', category: 'chat' })
  const providers: HarnessProvider[] = first.providers

  const failures: string[] = []
  const slowest: Array<{ id: string, ms: number }> = []
  let fieldsChecked = 0
  let untranslatedFields = 0
  let unlabelledFields = 0

  // `HARNESS_ONLY=elevenlabs,voicevox` narrows the sweep to the listed provider ids.
  const only = process.env.HARNESS_ONLY?.split(',').map(entry => entry.trim()).filter(Boolean)
  const selected = only?.length
    ? providers.filter(provider => only.includes(provider.id))
    : providers

  try {
    for (const provider of selected) {
      const startedAt = Date.now()
      const harness = await navigate(page, host, { providerId: provider.id, category: provider.category })
      const elapsed = Date.now() - startedAt
      slowest.push({ id: provider.id, ms: elapsed })

      const visible = provider.fields.filter(field => !field.hidden)
      const labels = await page.evaluate(
        keys => keys.map(key => window.__harness.translate(key)),
        visible.map(field => field.labelKey),
      )
      const pageText = await page.evaluate(() => document.body.innerText)
      const controlCount = await page.evaluate(() => document.querySelectorAll('input, select, textarea, [role="checkbox"], [role="switch"], [role="slider"], [role="combobox"], button[role="combobox"]').length)

      // Three distinct failures: an untranslated key draws the key itself, a field the
      // form did not draw has no label, and a drawn control that cannot be counted means
      // the renderer skipped one.
      const untranslated = visible.filter((field, index) => labels[index] === field.labelKey)
      const unlabelled = visible.filter((field, index) => {
        const label = labels[index]
        return label !== field.labelKey && !pageText.includes(label)
      })

      fieldsChecked += visible.length

      const problems: string[] = []
      if (untranslated.length) {
        untranslatedFields += untranslated.length
        problems.push(`untranslated: ${untranslated.map(field => field.key).join(', ')}`)
      }
      if (unlabelled.length) {
        unlabelledFields += unlabelled.length
        problems.push(`not drawn: ${unlabelled.map(field => field.key).join(', ')}`)
      }
      if (controlCount < visible.length)
        problems.push(`${controlCount} controls for ${visible.length} fields`)
      // Network failures come from the harness closing the network; anything else the
      // page reported, such as an unresolved component, is a real failure.
      const realErrors = harness.errors.filter(line => !NETWORK_NOISE.test(line))
      if (realErrors.length)
        problems.push(`errors: ${realErrors.slice(0, 3).join(' | ')}`)

      if (problems.length) {
        failures.push(`${provider.id} (${provider.category}): ${problems.join('; ')}`)
        check('form', provider.id, false, problems.join('; '))
        if (process.env.HARNESS_VERBOSE) {
          console.log(`  [verbose] missingKeys=${JSON.stringify(harness.missingKeys)}`)
          console.log(`  [verbose] pageText=${JSON.stringify(pageText.slice(0, 1500))}`)
        }
      }
    }
  }
  finally {
    await page.close()
  }

  slowest.sort((a, b) => b.ms - a.ms)
  const totalSeconds = Math.round(slowest.reduce((sum, entry) => sum + entry.ms, 0) / 1000)
  console.log(`  ${providers.length} pages in ${totalSeconds}s; slowest: ${slowest.slice(0, 5).map(entry => `${entry.id} ${entry.ms}ms`).join(', ')}`)
  console.log(`  blocked ${offline.blocked.length} out-of-process requests`)
  check(
    'form',
    `${selected.length} providers / ${fieldsChecked} declared fields rendered, ${untranslatedFields} untranslated, ${unlabelledFields} not drawn`,
    failures.length === 0,
    failures.slice(0, 10).join('\n'),
  )
}

// ---------------------------------------------------------------------------
// Scenario: a chat provider talking to a local model server
// ---------------------------------------------------------------------------

/**
 * Type a base URL and key the way a user would, then wait for the model browser to fetch
 * the list from the local server and read the store back: the values must persist under
 * the field names the provider declares.
 */
async function chatScenario(host: Host, model: LocalModelServer): Promise<void> {
  console.log('\n[chat] openai-compatible against a local model server')
  const providerId = 'openai-compatible'
  const opened = await openProviderPage(host, { providerId, category: 'chat' })
  const { page, harness } = opened

  try {
    // The label keys come from the provider's own declaration.
    const declared = harness.providers.find(provider => provider.id === providerId)
    const keyOf = (field: string) => declared?.fields.find(entry => entry.key === field)?.labelKey ?? ''
    const [baseUrlLabel, apiKeyLabel] = await page.evaluate(
      keys => keys.map(key => window.__harness.translate(key)),
      [
        keyOf('baseUrl'),
        keyOf('apiKey'),
      ],
    )

    const baseUrl = page.getByLabel(baseUrlLabel).first()
    check('chat', 'base URL control is labelled and editable', await baseUrl.count() > 0, baseUrlLabel)
    await baseUrl.fill(`${model.origin}/v1`)

    const apiKey = page.getByLabel(apiKeyLabel).first()
    check('chat', 'api key control is labelled and editable', await apiKey.count() > 0, apiKeyLabel)
    await apiKey.fill('harness-key')

    // The model browser fetches on mount and whenever the credential changes; the
    // explicit refresh makes the assertion independent of that debounce.
    const requestsBefore = model.modelListRequests
    await page.getByRole('button', { name: /refresh/i }).first().click()

    const sawModel = await page.waitForFunction(
      () => window.__harness.modelsOf('openai-compatible').some(entry => entry.id === 'local-tiny'),
      null,
      { timeout: 30_000 },
    ).then(() => true).catch(() => false)
    check('chat', `local server's model reached the store (${model.modelListRequests - requestsBefore} list requests)`, sawModel)

    // And that it is drawn: the model browser's own select, opened.
    await page.getByRole('combobox').last().click()
    const option = page.getByRole('option', { name: /local-tiny/i }).first()
    const optionVisible = await option.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false)
    check('chat', 'model is offered in the model browser select', optionVisible)
    if (optionVisible)
      await option.click()

    const saved = await page.evaluate(() => window.__harness.optionsOf('openai-compatible'))
    check('chat', 'typed values were persisted under the declared field names', saved.baseUrl === `${model.origin}/v1` && saved.apiKey === 'harness-key', JSON.stringify(saved))

    await screenshot(page, 'chat-openai-compatible')
  }
  finally {
    await opened.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: the voice playground with a real local model
// ---------------------------------------------------------------------------

/**
 * Kokoro runs in this browser from the on-disk cache (weights, tokenizer, voice embedding).
 * The assertion is the playground's audio element with a decoded duration, which requires
 * `tasks` gating, the store's voice list, the engine worker and `handleGenerateSpeech`.
 */
async function speechScenario(host: Host, misses: string[]): Promise<void> {
  console.log('\n[speech] kokoro-local synthesizes in the voice playground')
  const providerId = 'kokoro-local'
  // `q8` is the quantization the on-disk cache holds; this run has no GPU and the
  // scenario tests the playground, not device quantization choice.
  const opened = await openProviderPage(host, {
    providerId,
    category: 'speech',
    seed: {
      [providerId]: { model: 'q8' },
    },
  })
  const { page } = opened

  try {
    const configured = await page.evaluate(() => window.__harness.isConfigured('kokoro-local'))
    check('speech', 'local engine reports itself configured without a key', configured)

    const textarea = page.locator('textarea').first()
    check('speech', 'playground renders a text input', await textarea.count() > 0)
    await textarea.fill('Hello from a real local model.')

    // The voice select is populated from the store; the first option is picked
    // automatically, so the button being enabled is the signal that voices arrived.
    const testVoice = page.getByRole('button', { name: /test voice/i }).first()
    const enabled = await page.waitForFunction(
      () => Array.from(document.querySelectorAll('button')).some(button => /test voice/i.test(button.textContent ?? '') && !button.disabled),
      null,
      { timeout: 120_000 },
    ).then(() => true).catch(() => false)
    check('speech', 'playground enabled itself once voices loaded', enabled)

    const audio = page.locator('audio')
    const startedAt = Date.now()
    if (enabled)
      await testVoice.click()
    const played = await audio.waitFor({ state: 'attached', timeout: 600_000 }).then(() => true).catch(() => false)
    const elapsed = Math.round((Date.now() - startedAt) / 1000)
    check('speech', `synthesis produced an audio element (${elapsed}s, ${misses.length} cache misses)`, played)

    if (played) {
      const src = await audio.getAttribute('src')
      const bodyText = await page.evaluate(() => document.body.innerText)
      check('speech', 'audio element carries a blob URL', Boolean(src?.startsWith('blob:')), src ?? '')
      check('speech', 'playground reported a decoded duration', /\d+(?:\.\d+)?s/.test(bodyText))

      // After a real load, the quantization this run used must report as cached and the
      // rest as absent.
      await page.locator('button[title="Refresh"]').first().click()
      const cacheReported = await page.waitForFunction(
        () => {
          const text = document.body.innerText
          return /Models on this device/.test(text) && /Cached/.test(text) && /Not downloaded/.test(text)
        },
        null,
        { timeout: 30_000 },
      ).then(() => true).catch(() => false)
      const cacheText = await page.evaluate(() => document.body.innerText)
      check(
        'speech',
        'the provider page reports which of its models are cached',
        cacheReported,
        cacheReported
          ? ''
          : cacheText.slice(0, 400),
      )

      await screenshot(page, 'speech-kokoro-local')
    }
  }
  finally {
    await opened.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: the model cache manager
// ---------------------------------------------------------------------------

/**
 * The panel routes a user to the provider that owns a scope and acts on scopes no provider
 * claims: rows are the registered stores, provider-backed rows link to that provider's
 * page, and an unowned scope asks before deleting.
 */
async function cacheScenario(host: Host): Promise<void> {
  console.log('\n[cache] the model cache manager routes each scope to its provider')
  const opened = await openProviderPage(host, { providerId: 'cache', category: 'cache' })
  const { page } = opened

  try {
    const stores = await page.evaluate(() => window.__harness.cacheStores())
    check('cache', 'this build registered at least one model store', stores.length > 0, stores.join(', '))

    const bodyText = await page.evaluate(() => document.body.innerText)
    const missing = stores.filter(id => !bodyText.includes(id))
    check('cache', `every registered store has a row (${stores.length})`, missing.length === 0, missing.join(', '))

    // A provider-backed scope links to the provider page rather than offering its own
    // delete: the store knows bytes, the provider knows model ids.
    const links = await page.evaluate(() => Array
      .from(document.querySelectorAll('a[href^="/settings/providers/"]'))
      .map(link => link.getAttribute('href') ?? ''))
    const declared = await page.evaluate(() => {
      const harness = window.__harness
      return {
        known: harness.providers.map(provider => provider.id),
        byStore: harness.cacheProviders(),
      }
    })
    const expected = Object.values(declared.byStore).flat().filter(id => declared.known.includes(id))
    const unlinked = expected.filter(id => !links.some(href => href.endsWith(`/${id}`)))
    check(
      'cache',
      `every provider a scope declares is linked (${expected.length})`,
      expected.length > 0 && unlinked.length === 0,
      unlinked.join(', '),
    )

    const totalShown = /\d+(?:\.\d+)?\s?(?:B|kB|MB|GB)\s+total/i.test(bodyText)
    check('cache', 'the panel reports a total', totalShown)

    // A scope no provider declares (`needle` caches a pacing asset) is the panel's only
    // write; it asks for confirmation first.
    const orphanStores = Object.entries(declared.byStore)
      .filter(([, ids]) => !ids.some(id => declared.known.includes(id)))
      .map(([store]) => store)
    const orphanPrompt = await page.getByText(/No provider owns this scope/i).count()
    check(
      'cache',
      `a scope no provider declares asks before deleting (${orphanStores.join(', ')})`,
      orphanPrompt === orphanStores.length && orphanPrompt > 0,
      `${orphanPrompt} prompt(s)`,
    )

    const keep = page.getByRole('button', { name: /^keep$/i }).first()
    check('cache', 'the orphan prompt offers a way to keep the scope', await keep.count() > 0)
    await keep.click()
    const keptGone = await page.getByText(/No provider owns this scope/i).count() === 0
    check('cache', 'choosing to keep the scope dismisses the prompt', keptGone)

    await page.getByRole('button', { name: /refresh/i }).first().click()
    const stillThere = await page.waitForFunction(
      ids => ids.every((id: string) => document.body.innerText.includes(id)),
      stores,
      { timeout: 10_000 },
    ).then(() => true).catch(() => false)
    check('cache', 'refresh re-measures without dropping a row', stillThere)

    await screenshot(page, 'cache-manager')
  }
  finally {
    await opened.close()
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const requested = process.argv.slice(2).filter(arg => !arg.startsWith('-'))
const scenarios = requested.length
  ? requested
  : ['form', 'chat', 'speech', 'cache']

await mkdir(outputDir, { recursive: true })

const model = await startLocalModelServer()
const host = await startHost()
const modelMisses: string[] = []
const offline = { blocked: [] as string[] }
await blockExternalNetwork(host.context, offline.blocked)
await routeModelsToDisk(host.context, host.origin, modelMisses)

console.log(`host:         ${host.origin}`)
console.log(`model server: ${model.origin}`)
console.log(`scenarios:    ${scenarios.join(', ')}`)

try {
  if (scenarios.includes('form'))
    await formScenario(host, offline)
  if (scenarios.includes('chat'))
    await chatScenario(host, model)
  if (scenarios.includes('speech'))
    await speechScenario(host, modelMisses)
  if (scenarios.includes('cache'))
    await cacheScenario(host)
}
catch (error) {
  // Write the summary even when a scenario throws.
  console.error(`\n[harness] scenario failed: ${error instanceof Error
    ? error.stack ?? error.message
    : String(error)}`)
  process.exitCode = 1
}
finally {
  await host.close()
  await model.close()
}

const failed = checks.filter(entry => !entry.ok)
const summary = {
  generatedAt: new Date().toISOString(),
  host: host.origin,
  modelServer: model.origin,
  modelCacheMisses: modelMisses,
  blockedRequests: offline.blocked,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
}
await writeFile(resolve(outputDir, 'summary.json'), JSON.stringify(summary, null, 2))

console.log(`\n${summary.passed}/${checks.length} checks passed`)
if (failed.length) {
  console.log(`\n${failed.length} failed:`)
  for (const entry of failed) {
    console.log(`  [${entry.scenario}] ${entry.name}${entry.detail
      ? ` 鈥?${entry.detail}`
      : ''}`)
  }
  process.exitCode = 1
}
