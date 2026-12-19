/**
 * The runtime-download chain, DRIVER SIDE ONLY.
 *
 * The law of this file: it proves the VRM driver works UNDER THE CONTRACT. Everything it imports at
 * runtime is either `packages/model-driver-vrm` (the shipped picker entry, the catalog, the import
 * entry, the storage layout, the driver's own copy) or the contract vocabulary of
 * `@proj-airi/stage-renderer-sdk`. No application code rides in: no settings page, no card store, no
 * app locale tree, no in-process host, no dialog — host behavior and host internals are not assumed
 * anywhere, and nothing here reads a host data structure.
 *
 * What the host owes under the contract, this lane IMPLEMENTS once, against the interface (the
 * sanctioned shape of "another implementation of the SDK interface"): `HostServices` — logging, an
 * in-memory live-value channel, a recording prompt channel, inert cue/pointer/theme/ui surfaces —
 * and the durable storage view (`./support/durable-port`, raw IndexedDB behind `HostStorageInterface`).
 * The driver cannot tell the difference, because the contract is all a driver ever sees.
 *
 * The proven chain, entirely through driver code: the shipped `VRMPicker.vue` renders its own copy,
 * its own catalog rows and `formatBytes` sizes; a failed row is an in-row message plus a retry with
 * NO import request and NO storage write (D-11: a download acquires input, stores nothing); a paced
 * row streams through the driver's own reader loop, hands the assembled `File` to `requestImport`,
 * and the lane — acting as the host the contract describes — runs the driver's OWN
 * `createImportEntry(...).probe` → `confirmImport` under lane-minted ids; the record and the
 * byte-identical model land in the storage view, the picker's own refresh lists the model, and
 * Confirm emits exactly the pair that was committed. The last test restarts the driver's world: a
 * SECOND storage view over the same IndexedDB store answers the record and the bytes unchanged.
 *
 * What is faked, exactly: the byte ORIGIN, not the mechanics. The catalog's CDN URL is rewritten to
 * the fixture origin, which serves the same `AvatarSample_B.vrm` (the file the real URL serves,
 * staged by the download-only assets script) with the same response semantics:
 * `access-control-allow-origin: *`, a real `Content-Length`, a streamed body the driver's own reader
 * loop consumes. The Sample-A row has no staged bytes, so its mapped answer is a genuine 404 — which
 * is how the failure path gets asserted without a synthetic throw.
 *
 * Live2D stays out: its provider session is a page-global singleton owned by
 * `live2d-driver.browser.test.ts` (single-tenant law), and that file's golden already imports and
 * renders the very bytes the Live2D catalog names.
 */

import type { HostServices, ModelImportRequest, ModelPromptPublication, ModelSelection } from '@proj-airi/stage-renderer-sdk'
import type { App } from 'vue'
import type { LocaleMessages } from 'vue-i18n'

// The contract vocabulary — types plus the two constants the interfaces themselves name. This is
// the law being implemented, not host machinery: nothing below imports `host/` or `testing/`.
import { ContractFailureCode, HostWindowKind, MODEL_DRIVER_CONTRACT_VERSION } from '@proj-airi/stage-renderer-sdk'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

import driverLocales from '../../model-driver-vrm/src/locales'
// The subject: the VRM driver, through its own shipped entry points.
import VRMPicker from '../../model-driver-vrm/src/picker'

import { VRM_DOWNLOADABLE_MODELS } from '../../model-driver-vrm/src/catalog'
import { createImportEntry } from '../../model-driver-vrm/src/import'
import { VRM_DRIVER_ID } from '../../model-driver-vrm/src/manifest'
import { listModelRecords, readModelBytes } from '../../model-driver-vrm/src/storage'
import { createIdbHostStorage, deleteIdbHostStorage } from './support/durable-port'

// The lane's own look, not the app's: atomic utilities so the screenshots photograph what the
// classes mean. The reset and the shared root config are build infrastructure (no app module
// imports them here — the config file is the repo's own). NOTICE: the compiled sheet itself is
// loaded LATER, in `beforeAll` — a static import would race: every import of this module is fetched
// in parallel, and `virtual:uno.css` generated BEFORE the picker SFC is transformed simply lacks
// the picker's exact utilities (the sheet then never updates inside the test page).
import '@fontsource-variable/dm-sans/index.css'
import '@unocss/reset/tailwind.css'

const IDB_NAME = 'airi-e2e-picker-download'

const quiet = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

// ---------------------------------------------------------------- the host half, implemented once

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  // The driver's own records, self-namespaced under `model-drivers.vrm` (P3-D23): this lane never
  // merges the app tree, so every string asserted below is copy the driver ships and owns.
  messages: { en: driverLocales.en as unknown as LocaleMessages<object> },
})

/** Everything the lane recorded as "the host saw" — the lane is the host, so this is its logbook. */
const importRequests: ModelImportRequest[] = []
const promptPublications: ModelPromptPublication[] = []
const selections: ModelSelection[] = []
/** The bytes the picker handed over, captured before the driver consumed the File. */
let handedBytes: Uint8Array | undefined
let committed: ModelSelection | undefined
let mintCount = 0
/** The container the currently mounted picker sees; `mountPicker` replaces it with a fresh view. */
let services: HostServices

function createServices(storage: ReturnType<typeof createIdbHostStorage>): HostServices {
  const live = new Map<string, unknown>()
  const liveWatchers = new Map<string, Set<(value: unknown) => void>>()
  const fire = (key: string) => liveWatchers.get(key)?.forEach(handler => handler(live.get(key)))
  return {
    modelDriverId: VRM_DRIVER_ID,
    contract: MODEL_DRIVER_CONTRACT_VERSION,
    log: quiet,
    storage,
    sharedValue: {
      get: <T>(key: string) => live.get(key) as T | undefined,
      set: <T>(key: string, value: T) => {
        live.set(key, value)
        fire(key)
      },
      remove: (key: string) => {
        live.delete(key)
        fire(key)
      },
      watch: <T>(key: string, handler: (value: T | undefined) => void) => {
        const set = liveWatchers.get(key) ?? new Set()
        set.add(handler as (value: unknown) => void)
        liveWatchers.set(key, set)
        return () => set.delete(handler as (value: unknown) => void)
      },
      sync: () => {},
    },
    prompt: {
      publish: (publication) => {
        promptPublications.push(publication)
      },
      onResolution: () => () => {},
    },
    // No mount exists in this lane; a cue send has no target, and the honest answer is the contract's.
    cues: {
      send: async () => ({
        ok: false,
        // The contract's own no-target answer: an envelope nothing in this window can settle.
        error: { code: ContractFailureCode.INVALID_ENVELOPE, message: 'no mount is attached in this test host' },
      }),
      subscribe: () => () => {},
    },
    pointer: {
      subscribe: () => () => {},
    },
    theme: {
      accentHue: 220.44,
      isDark: true,
      onChange: () => () => {},
    },
    ui: {
      toast: () => {},
    },
    i18n: {
      t: (key, params) => i18n.global.t(key, params ?? {}),
      locale: 'en',
    },
    runtime: { windowKind: HostWindowKind.SETTINGS, debug: {} },
  }
}

/**
 * The host's import surface, as the contract describes it: the picker hands over input and the host
 * runs the DRIVER's import entry, committing under ids the host mints (`Adapter.mintModelId` — here,
 * a counter; identity is the host's half, so the lane plays it and asserts nothing about it).
 */
async function requestImport(request: ModelImportRequest): Promise<void> {
  importRequests.push(request)
  const [file] = request.files
  if (!file)
    return
  handedBytes = new Uint8Array(await file.arrayBuffer())

  const entry = await createImportEntry({ services })
  const probed = await entry.probe({ files: request.files })
  if (!probed.ok)
    throw new Error(`probe refused: ${probed.error.message}`)

  const modelId = `model_${++mintCount}`
  const profileId = 'profile_default'
  const committedResult = await probed.value.confirmImport!({
    selections: [
      { partIndex: 0, modelId, profileId },
    ],
  })
  if (!committedResult.ok)
    throw new Error(`commit refused: ${committedResult.error.message}`)
  const entryResult = committedResult.value.entries[0]
  if (!entryResult?.result.ok) {
    throw new Error(`entry refused: ${entryResult?.result.ok === false
      ? entryResult.result.error.message
      : 'no entry'}`)
  }
  committed = { modelId, profileId }
}

// ---------------------------------------------------------------- fetch shim (origin-only)

const realFetch = globalThis.fetch.bind(globalThis)
/** When set, the next catalog download holds its first chunk back — the deterministic progress window. */
let paceNextDownload = false
let baseUrl = ''

function catalogResponse(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url
  const row = VRM_DOWNLOADABLE_MODELS.find(model => model.url === url)
  if (!row)
    return realFetch(input, init)
  return realFetch(`${baseUrl}/vrm/${row.fileName}`, init).then(async (response) => {
    if (!response.ok || !response.body)
      return response
    const reader = response.body.getReader()
    let held = false
    const stream = new ReadableStream({
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        if (paceNextDownload && !held) {
          held = true
          await new Promise(resolve => setTimeout(resolve, 400))
        }
        controller.enqueue(value)
      },
      cancel: reason => reader.cancel(reason),
    })
    // Headers ride verbatim, so the driver still sees the real `Content-Length` and takes its declared-size path.
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers })
  })
}

// ---------------------------------------------------------------- mount lifecycle

let app: App | undefined
let rootElement: HTMLElement | undefined

function mountPicker(storage: ReturnType<typeof createIdbHostStorage>): void {
  app?.unmount()
  rootElement?.remove()
  services = createServices(storage)
  rootElement = document.createElement('div')
  // Wide enough for the picker's own `md:` two-column grid; element-scoped shots never crop.
  rootElement.style.cssText = 'position: fixed; left: 0; top: 0; width: 1100px; max-height: 800px; overflow-y: auto; color-scheme: dark; background: rgb(18 18 18); padding: 16px; box-sizing: border-box;'
  document.body.append(rootElement)
  const mounted = createApp({
    render: () => h(VRMPicker, {
      services,
      requestImport,
      onSelect: (selection: ModelSelection) => selections.push(selection),
    }),
  })
  mounted.use(i18n)
  mounted.mount(rootElement)
  app = mounted
}

const text = () => rootElement?.textContent ?? ''
const has = (needle: string) => text().includes(needle)
function buttonWith(needle: string): HTMLButtonElement | undefined {
  return [
    ...(rootElement?.querySelectorAll('button') ?? []),
  ].find(el => el.textContent?.includes(needle))
}
/** The action button of one catalog row, located by its displayed name. */
function downloadButton(name: 'AvatarSample_A' | 'AvatarSample_B'): HTMLButtonElement | undefined {
  const li = [
    ...(rootElement?.querySelectorAll('li') ?? []),
  ].find(row => row.textContent?.includes(name))
  return li?.querySelector('button') ?? undefined
}

beforeAll(async () => {
  await page.viewport(1280, 800)
  // A dark canvas so the shot reads as the driver's own UI (its palette is neutral-dark); this is
  // the lane's backdrop choice, not an app stylesheet.
  document.documentElement.style.colorScheme = 'dark'
  document.body.style.background = 'rgb(18, 18, 18)'

  const fixtures = await commands.getFixtures()
  baseUrl = fixtures.baseUrl
  globalThis.fetch = catalogResponse as typeof fetch

  // A store that never met this file starts empty; afterAll deletes the database.
  await deleteIdbHostStorage(IDB_NAME)

  // By now every static import — the picker SFC included — has been transformed server-side, so
  // the sheet generated for THIS request already carries the picker's utilities. The import block
  // above explains why a static `import 'virtual:uno.css'` silently loses that race, and the gate
  // below is the second safeguard against the dev server's transform cache.
  await import('virtual:uno.css')

  mountPicker(createIdbHostStorage(IDB_NAME))
  await vi.waitFor(() => expect(has('VRM models')).toBe(true), { timeout: 15_000 })

  // The screenshots claim to show styled UI, so the gate is the PICKER'S OWN shipped DOM: its
  // utilities must COMPUTE in this browser, or the lane fails loudly instead of photographing a
  // bare tree. NOTICE: two dev-server quirks make "the page imported uno.css" insufficient in a
  // full-suite run — (1) static imports fetch in parallel, so the sheet can be generated before
  // the picker SFC registers its rules, and (2) whichever page asks for `virtual:uno.css` FIRST
  // warms a vite transform cache that later pages reuse verbatim, even when the shared uno
  // context has since grown. So the lane fetches the RAW sheet through a cache-busting URL — a
  // miss forces regeneration from the CURRENT context — and adopts it as the final stylesheet.
  // A run where the server cannot serve complete CSS fails right here, before any screenshot.
  // The dev server serves the same sheet RAW at /@id/virtual:uno.css?direct (discovered empirically;
  // the page's own copy arrives as the `/__uno.css` HTML-injected stylesheet), and varying the query
  // misses vite's transform cache, so this request regenerates against the CURRENT uno context.
  const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
  expect(sheetResponse.ok, 'the dev server re-serves the compiled utility sheet').toBe(true)
  const sheetCss = await sheetResponse.text()
  expect(sheetCss, 'regenerated CSS carries the picker SFC rules').toMatch(/\.rounded\s*\{/)
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(sheetCss)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]

  const header = rootElement?.querySelector('header')
  expect(header, 'the picker mounted').toBeTruthy()
  expect(getComputedStyle(header!).display, 'uno utilities must reach the browser').toBe('flex')
  const cancel = buttonWith('Cancel')!
  const cancelStyle = getComputedStyle(cancel)
  expect(cancelStyle.borderRadius, 'computed values come back in px (the `rounded` scale)').toBe('4px')
  expect(cancelStyle.padding, '`py-1 px-2` on the shipped action button').toBe('4px 8px')
  expect(cancelStyle.backgroundColor, 'the `bg-neutral-800` surface').not.toBe('rgba(0, 0, 0, 0)')
})

afterAll(async () => {
  globalThis.fetch = realFetch
  app?.unmount()
  rootElement?.remove()
  await deleteIdbHostStorage(IDB_NAME)
})

const declared = VRM_DOWNLOADABLE_MODELS.find(row => row.id === 'avatar-sample-b')?.byteSize ?? 0

// ---------------------------------------------------------------- the flow

describe('the VRM driver downloads, commits and survives restarts on its own contract surface', () => {
  it('the picker lists its catalog rows over empty storage, in its own copy', async () => {
    // The first read of the empty store is async; the loading line gives way to the empty one.
    await vi.waitFor(() => expect(has('This driver holds no VRM models yet.')).toBe(true), { timeout: 5_000 })
    expect(has('Available to download')).toBe(true)
    expect(has('AvatarSample_A')).toBe(true)
    // `formatBytes(model.byteSize)` — the driver's catalog is the only source the row text came from.
    expect(has(`${(declared / (1024 * 1024)).toFixed(1)} MB`)).toBe(true)
    // Nothing was acquired and nothing was written: the picker alone can neither import nor store.
    expect(importRequests.length).toBe(0)
    expect((await services.storage.keys()).length).toBe(0)
    await page.screenshot({ element: rootElement, path: 'artifacts/picker-catalog-rows.png' })
  })

  it('a failed download is an in-row message plus a retry — no request, no bytes, no write', async () => {
    downloadButton('AvatarSample_A')!.click()
    await vi.waitFor(() => expect(has('Failed: Download failed: HTTP 404')).toBe(true), { timeout: 10_000 })
    expect(has('Retry')).toBe(true)
    expect(importRequests.length).toBe(0)
    expect((await services.storage.keys()).length).toBe(0)
    expect(selections.length).toBe(0)
    await page.screenshot({ element: rootElement, path: 'artifacts/picker-download-failed.png' })
  })

  it('a paced download hands the host a File of the declared bytes; the import entry commits them', async () => {
    paceNextDownload = true
    downloadButton('AvatarSample_B')!.click()
    // The deterministic 400 ms first-chunk hold means the progress label is on screen, not raced past.
    await vi.waitFor(() => expect(buttonWith('Downloading…')?.textContent).toMatch(/Downloading… \d+%/), { timeout: 10_000 })
    // The request ARRIVES when the picker calls `requestImport`, but the host half of the contract —
    // reading the 27 MB File, probing, committing — is still running then. `committed` lands last,
    // so it is the honest gate for everything below.
    await vi.waitFor(() => expect(committed).toBeTruthy(), { timeout: 60_000 })

    // The input the host received is the catalog's file, complete.
    const [file] = importRequests[0]!.files
    expect(file.name).toBe('AvatarSample_B.vrm')
    expect(file.size).toBe(declared)
    expect(handedBytes?.byteLength).toBe(declared)

    // The commit ran through the DRIVER's own import entry on the contract storage view: the record
    // reads back through the driver's own reader, and the bytes are the bytes the stream delivered.
    const records = await listModelRecords(services.storage)
    expect(records.map(record => record.modelId)).toEqual([committed!.modelId])
    expect(records[0]!.name).toBe('AvatarSample_B')
    expect(records[0]!.byteSize).toBe(declared)
    const stored = await readModelBytes(services.storage, committed!.modelId)
    expect(stored?.byteLength).toBe(declared)
    expect(stored!.every((value, index) => value === handedBytes![index])).toBe(true)

    // A prompt-capable driver publishes per model and profile — the commit path owns that, and the
    // recording channel proves it happened without a host prompt service anywhere in sight.
    expect(promptPublications.some(publication => publication.modelId === committed!.modelId && publication.profileId === committed!.profileId)).toBe(true)

    // The picker's own refresh lists what is stored now: the row moved from "available" to "held".
    expect(has('1 profile')).toBe(true)
    await page.screenshot({ element: rootElement, path: 'artifacts/picker-imported.png' })
  })

  it('each model is a preview card whose details appear on hover', async () => {
    const card = [
      ...(rootElement?.querySelectorAll<HTMLButtonElement>('li > button') ?? []),
    ].find(el => el.textContent?.includes('1 profile'))
    expect(card, 'the imported model is a card').toBeTruthy()
    // The preview is the card body, so the name and profile count stay visible without hovering.
    expect(card!.textContent).toContain('AvatarSample_B')
    expect(card!.textContent).toContain('1 profile')

    const detail = card!.parentElement!.querySelector<HTMLElement>('div')!
    expect(getComputedStyle(detail).opacity, 'the metadata is hidden until hovered').toBe('0')

    await page.elementLocator(card!).hover()
    await vi.waitFor(() => expect(getComputedStyle(detail).opacity).toBe('1'), { timeout: 5_000 })
    expect(detail.textContent).toContain('Model')
    expect(detail.textContent).toContain('Size')
    expect(detail.textContent).toContain('Catalogue')
    expect(detail.textContent).toContain('expressions')
    await page.screenshot({ element: rootElement, path: 'artifacts/picker-card-hover.png' })
    await page.elementLocator(card!).unhover()
  })

  it('confirm emits exactly the pair the driver holds — ids the host minted, nothing else', async () => {
    // Pick the record row (the download rows show sizes, the record row shows its profile count).
    const findRow = () => [
      ...(rootElement?.querySelectorAll<HTMLButtonElement>('li > button') ?? []),
    ].find(el => el.textContent?.includes('1 profile'))
    await vi.waitFor(() => expect(findRow()).toBeTruthy(), { timeout: 10_000 })
    findRow()!.click()
    buttonWith('Confirm')!.click()
    await vi.waitFor(() => expect(selections.length).toBe(1), { timeout: 5_000 })
    expect(selections[0]).toEqual({ modelId: committed!.modelId, profileId: committed!.profileId })
  })

  it('restart: a fresh storage view over the same IndexedDB still serves the driver its model', async () => {
    // Nothing is remembered in test memory for this claim: a SECOND implementation of the contract
    // view, over the same database, behind a freshly mounted picker. Same driver code, cold eyes.
    const reopened = createIdbHostStorage(IDB_NAME)
    mountPicker(reopened)
    await vi.waitFor(() => expect(has('1 profile')).toBe(true), { timeout: 15_000 })
    expect(has('AvatarSample_B')).toBe(true)

    const records = await listModelRecords(reopened)
    expect(records.map(record => record.modelId)).toEqual([committed!.modelId])
    const bytes = await readModelBytes(reopened, committed!.modelId)
    expect(bytes?.byteLength).toBe(declared)
    expect(bytes!.every((value, index) => value === handedBytes![index])).toBe(true)
    await page.screenshot({ element: rootElement, path: 'artifacts/picker-restarted.png' })
  })
})
