/**
 * The shipped devtools plugin-host page, mounted for real, driven by real clicks (handover
 * plan §5.6's user-facing signal, rosetta §"Provider Pull" bridge law).
 *
 * Everything below the seam is production code: the page component is
 * `packages/stage-pages/src/pages/devtools/plugin-host.vue` itself, the store is
 * `usePluginHostInspectorStore`, and the feed is stage-web's own
 * `attachPluginInspectorBridge` — the exact projection the shipping app wires after its
 * served boot. What this lane swaps for the app is only the hosting: a bare Vue root in
 * the test page instead of the router, and a platform whose sources are the fixture
 * origin plus the real bundled table.
 *
 * The screenshots this file writes (gitignored `src/artifacts/`) are therefore not mocks
 * of the devtools UI — they ARE it, rendering live registry state, and the assertions run
 * against the DOM the page itself produced: a Disable click must move the PLATFORM's
 * policy (not just a chip), and a Reimport click must make the fixture server log a
 * second GET for the record's entry.
 */

import type { BundledPluginEntry, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { createProviderPluginRegistry, resetProviderPluginServices } from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createPluginsApiSource, createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'

import PluginHostPage from '../../../packages/stage-pages/src/pages/devtools/plugin-host.vue'

import { CATALOGUE_ADDRESSES, ensureRecords, WEB_BUNDLED_RECORDS } from '../../../apps/stage-web/src/libs/plugin-bundled-records'
// The two production files, imported as files — not reimplemented.
import { attachPluginInspectorBridge } from '../../../apps/stage-web/src/libs/plugin-inspector-bridge'
import { FIXTURE_ADDRESSES } from './support/fixtures'

import 'virtual:uno.css'

const STORE_KEY = 'airi:handover-e2e:devtools:v1'
const EXTENDED_ADDRESS = FIXTURE_ADDRESSES.extended
const COMPLETION_TEXT = 'owl put the avatar to sleep'

const quiet = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

let baseUrl = ''
let platform: PluginPlatform
let registry: ReturnType<typeof createProviderPluginRegistry<{ id: string }>>
let root: HTMLElement
let container: import('vue').App | undefined

async function countHits(needle: string): Promise<number> {
  const hits = await (await fetch(`${baseUrl}/__hits`)).json() as string[]
  return hits.filter(hit => hit.includes(needle)).length
}

/** The card the page renders for one address (the address line is a font-mono div). */
function cardFor(address: string): HTMLElement {
  const addressLine = [
    ...document.querySelectorAll('div'),
  ]
    .find(element => element.className.includes('break-all') && element.textContent?.trim() === address)
  if (!addressLine)
    throw new Error(`no devtools card rendered for ${address}`)
  let node: HTMLElement | null = addressLine
  while (node && node.querySelectorAll('button').length < 2)
    node = node.parentElement
  if (!node)
    throw new Error(`no button row for ${address}`)
  return node
}

function buttonIn(card: HTMLElement, label: string): HTMLButtonElement {
  const button = [
    ...card.querySelectorAll('button'),
  ].find(element => element.textContent?.includes(label))
  if (!button)
    throw new Error(`no "${label}" button rendered`)
  return button
}

function bodyText(): string {
  return document.body.textContent ?? ''
}

async function settle(): Promise<void> {
  // Vue flushes reactivity on microtasks; two rAFs plus one flush cover the bridge awaits.
  await new Promise(resolve => setTimeout(resolve, 120))
}

async function waitForText(fragment: string, timeout = 5_000): Promise<void> {
  await vi.waitFor(() => expect(bodyText()).toContain(fragment), { timeout })
}

beforeAll(async () => {
  const fixtures = await commands.getFixtures()
  baseUrl = fixtures.baseUrl

  // The lane: bundled table + served extended cast, providers hook, its own store key.
  registry = createProviderPluginRegistry<{ id: string }>({
    session: () => ({}) as never,
    onCatalogueChange: () => {},
  })
  platform = createPlatform({
    store: createStoragePolicyStore(localStorage, STORE_KEY),
    log: quiet,
    byteTimeoutMs: 1_000,
  })
  const laneHost = {
    ...registry.host,
    removeProvidersByOwner: registry.removeByOwner,
    ownerOf: registry.ownerOf,
    collisions: registry.collisions,
  }
  platform.addSource(createBundledSource('bundled', WEB_BUNDLED_RECORDS as BundledPluginEntry[]))
  platform.addSource(createPluginsApiSource({
    listUrl: `${baseUrl}/api/plugins?full=1`,
    artifactUrl: (slug, relpath) => `${baseUrl}/api/plugins/${encodeURIComponent(slug)}/${relpath}`,
  }))
  await platform.registerSdkHook('providers', createProvidersSdkHook(laneHost as never, quiet))
  await platform.start()

  // A state MIXTURE worth photographing: loaded bundled records, a loaded served plugin,
  // an enabled-then-faulted stall, a refused MIME, grammar-invalid and collided listings,
  // a plain disabled sibling.
  await ensureRecords(platform, CATALOGUE_ADDRESSES as string[])
  await platform.enable(EXTENDED_ADDRESS)
  await platform.ensureLoaded(EXTENDED_ADDRESS)
  await platform.enable(FIXTURE_ADDRESSES.extra)
  await platform.ensureLoaded(FIXTURE_ADDRESSES.extra)
  await platform.enable(FIXTURE_ADDRESSES.slow)
  await platform.ensureLoaded(FIXTURE_ADDRESSES.slow).catch(() => {})
  await platform.enable(FIXTURE_ADDRESSES.wrongMime)
  await platform.ensureLoaded(FIXTURE_ADDRESSES.wrongMime).catch(() => {})

  // Mount the shipped page under the shipped bridge, same order the app uses.
  const { createApp } = await import('vue')
  const { createPinia } = await import('pinia')
  const pinia = createPinia()
  attachPluginInspectorBridge(platform, {
    root: `${baseUrl}/api/plugins`,
    knownAtBoot: new Set(platform.view().map(record => record.address)),
  }, pinia)

  await page.viewport(1280, 1000)
  root = document.createElement('div')
  root.style.cssText = 'position: fixed; left: 0; top: 0; width: 1200px; z-index: 99999; background: #fff; padding: 8px;'
  document.body.append(root)
  container = createApp(PluginHostPage)
  container.use(pinia)
  container.mount(root)
  await settle()
})

afterAll(async () => {
  container?.unmount()
  root?.remove()
  await fetch(`${baseUrl}/__unhide?slug=e2e-extended`)
  localStorage.removeItem(STORE_KEY)
  resetProviderPluginServices()
})

describe('the shipped devtools page over the shipped bridge', () => {
  it('renders the live registry — the summary tiles count what the platform actually holds', async () => {
    // The onMounted refresh ran through the real bridge (`inspect()`), so the cards are
    // the platform's own view, faults and all.
    await waitForText('e2e-extended')

    // Tile text is label-then-count across two divs; Vue keeps one space between them.
    const discovered = Number(bodyText().replace(/\s+/g, ' ').match(/Discovered\s*(\d+)/)?.[1] ?? -1)
    expect(discovered).toBe(platform.view().length)
    expect(discovered).toBeGreaterThanOrEqual(9) // 3 bundled + 6+ served fixture records

    // Faults the platform carries and the page must show: the stalled and MIME-refused
    // records read `faulted`, the collision pair reads `invalid`, the sibling `disabled`.
    expect(bodyText()).toContain('faulted')
    expect(bodyText()).toContain('invalid')
    expect(cardFor(EXTENDED_ADDRESS).textContent).toContain('loaded')
    expect(cardFor(FIXTURE_ADDRESSES.collided).textContent).toContain('invalid')
    expect(cardFor(FIXTURE_ADDRESSES.webless).textContent).toContain('disabled')

    // The deeper sections prove the snapshot is the REAL platform view, not a stub list:
    // live sessions enumerate the handed-off records, the transitions feed carries the
    // platform's own reason strings, and the policy pre mirrors the store JSON (§5.6).
    expect(bodyText()).toContain('Live Sessions')
    expect(bodyText()).toContain('Recent Transitions')
    expect(bodyText()).toContain('byte acquisition timed out') // the slow record's fault, verbatim
    expect(bodyText()).toContain('address collision') // the collide pair's validation, verbatim
    expect(bodyText()).toContain('entrypoint handed off') // the load transitions, verbatim
    expect(bodyText()).toContain('Persisted Policy')
    expect(bodyText()).toContain('"enabled"') // the policy JSON's own key
    await page.screenshot({ element: root, path: 'artifacts/devtools-plugin-host-overview.png' })
  })

  it('a Disable click on a card is a platform-law round trip (§7.1 through the UI)', async () => {
    buttonIn(cardFor(EXTENDED_ADDRESS), 'Disable').click()
    await settle()

    // Not a chip flip: the POLICY moved, and the provider left the live registry.
    expect(platform.view().find(record => record.address === EXTENDED_ADDRESS)?.state).toBe('disabled')
    const stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as { disabled?: string[] }
    expect(stored.disabled).toContain(EXTENDED_ADDRESS)
    expect(cardFor(EXTENDED_ADDRESS).textContent).toContain('disabled')
    expect(cardFor(EXTENDED_ADDRESS).textContent).toContain('Enable') // button offered back

    // The transitions feed records the move (§5.6: the page IS the published vocabulary).
    expect(bodyText()).toContain('loaded → disabled')
    await page.screenshot({ element: root, path: 'artifacts/devtools-plugin-host-disabled.png' })
  })

  it('enable, Load and Reimport through the buttons really re-execute the served bytes (§8.3)', async () => {
    buttonIn(cardFor(EXTENDED_ADDRESS), 'Enable').click()
    await settle()
    // The bridge path re-hands on enable for a record whose bytes the page still holds,
    // so `enabled` OR `loaded` is the honest post-Enable expectation; Load is offered
    // only while unloaded, so click it just when the page offers it.
    expect(['enabled', 'loaded']).toContain(platform.view().find(record => record.address === EXTENDED_ADDRESS)?.state)
    if (platform.view().find(record => record.address === EXTENDED_ADDRESS)?.state !== 'loaded') {
      buttonIn(cardFor(EXTENDED_ADDRESS), 'Load').click()
      await settle()
    }
    expect(cardFor(EXTENDED_ADDRESS).textContent).toContain('loaded')

    const before = await countHits('e2e-extended/dist/index.js')
    buttonIn(cardFor(EXTENDED_ADDRESS), 'Reimport').click()

    // The button drove a SECOND fetch of the entry artifact, and the fresh module re-ran
    // its install (§8.3's reimport, clicked by a user).
    await vi.waitFor(async () => expect(await countHits('e2e-extended/dist/index.js')).toBeGreaterThan(before), { timeout: 10_000 })
    await vi.waitFor(() => expect(platform.view().find(record => record.address === EXTENDED_ADDRESS)?.state).toBe('loaded'), { timeout: 10_000 })

    // The re-imported plugin still answers its function — same fixture endpoint, fresh code.
    interface PluginDefinition { createProvider?: (config: Record<string, unknown>) => { generate: (prompt: string) => Promise<{ choices: Array<{ message: { content: string } }> }> } }
    const definition = registry.providers().find(candidate => candidate.id === 'e2e-extended-chat') as unknown as PluginDefinition | undefined
    expect(definition).toBeDefined()
    const completion = await definition!.createProvider!({ apiKey: 'e2e-key', baseUrl: `${baseUrl}/v1/` }).generate('again')
    expect(completion.choices[0].message.content).toBe(COMPLETION_TEXT)
    await page.screenshot({ element: root, path: 'artifacts/devtools-plugin-host-reimport.png' })
  })
})
