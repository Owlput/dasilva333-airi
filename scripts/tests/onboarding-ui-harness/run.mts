// Printing progress is this CLI's interface, and the DOM reads below run inside
// `page.evaluate`, where `innerText` is the rendered text a user would see.
/* eslint-disable no-console, node/prefer-global/buffer, node/prefer-global/process, unicorn/prefer-dom-node-text-content */
/**
 * Drive the real onboarding panel in a real browser through Playwright.
 *
 * - `src/host/*` mounts the shipped `onboarding-v3.vue` and its stores; no app shell, no
 *   Electron main process, and nothing stubs the panel or its steps
 * - every harness call runs inside the page: the handle is an API of functions, not a
 *   snapshot, so what a check reads is what the panel holds at that moment
 * - the network is closed except loopback, so every step renders from local data
 * - scenarios: `tour` (Welcome → Finale, every step, ending in the atomic card commit),
 *   `quickstart` (the 60-second path), and the edge scenarios below: a half-finished draft
 *   (`partial`, `cockpit-partial`), older and thinner drafts (`legacy`), a draft naming
 *   providers this build no longer ships (`stale`), Back and reload (`resume`), module
 *   pruning (`prune`), the phone viewport (`narrow`), and leaving early (`abandon`)
 * - run: `node_modules/.bin/tsx scripts/tests/onboarding-ui-harness/run.mts [scenario]`
 * - screenshots and a machine-readable summary land in `tmp/onboarding-ui-e2e/`
 */
import type { Browser, BrowserContext, Page, Route } from 'playwright'

import type { OnboardingV3DraftState } from '../../../packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/stores/useOnboardingV3Draft'
import type { HarnessApi, HarnessCard, HarnessProvider, HarnessSession, HarnessStep } from './src/host/harness'

import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'
import { createServer as createViteServer } from 'vite'

const harnessDir = fileURLToPath(new URL('.', import.meta.url))
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const outputDir = resolve(repo, 'tmp', 'onboarding-ui-e2e')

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

/** Requests the harness itself refused, across every scenario's own context. */
const offline = { blocked: [] as string[] }

/** Requests the harness itself refused, and the browser reporting them. */
const NETWORK_NOISE = /ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_BLOCKED|Failed to load resource|net::|ERR_NAME_NOT_RESOLVED/

function check(scenario: string, name: string, ok: boolean, detail?: string): boolean {
  checks.push({ scenario, name, ok, detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  — ${detail}` : ''}`)
  return ok
}

// ---------------------------------------------------------------------------
// Browser + host
// ---------------------------------------------------------------------------

interface Host {
  origin: string
  browser: Browser
  close: () => Promise<void>
}

function isLoopback(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

/** Close the browser's network to everything but this machine. */
async function blockExternalNetwork(context: BrowserContext, blocked: string[]): Promise<void> {
  await context.route('**/*', (route: Route) => {
    const url = new URL(route.request().url())
    if (isLoopback(url) || url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:')
      return route.continue()
    blocked.push(url.href)
    return route.abort('internetdisconnected')
  })
}

async function startHost(): Promise<Host> {
  const vite = await createViteServer({
    configFile: resolve(harnessDir, 'vite.config.mts'),
    mode: 'development',
    server: { port: 5274, strictPort: false },
  })
  await vite.listen()
  const origin = vite.resolvedUrls?.local?.[0]?.replace(/\/$/, '')
  if (!origin)
    throw new Error('the harness dev server did not report a URL')

  const browser = await chromium.launch({
    headless: true,
    args: [
      // The hearing step asks for a microphone on mount; without a fake device that
      // rejection is a page error on a step that only needs to draw.
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // The speech step renders a preview player and the tour never clicks it.
      '--autoplay-policy=no-user-gesture-required',
      '--disable-gpu',
      '--unlimited-storage',
    ],
  })
  return {
    origin,
    browser,
    close: async () => {
      // Bound close so a page still loading a model cannot hang shutdown.
      await Promise.race([
        browser.close(),
        new Promise(resolveTimeout => setTimeout(resolveTimeout, 10_000)),
      ])
      await vite.close()
    },
  }
}

/** Report what the page itself said, for when a step fails to draw. */
function watchPage(page: Page): void {
  page.on('pageerror', error => console.log(`  [pageerror] ${error.message.split('\n')[0]}`))
  page.on('console', (message) => {
    const text = message.text()
    // The harness closes the network, so the resulting failures are its own noise.
    if (NETWORK_NOISE.test(text))
      return
    if (message.type() === 'error' || process.env.HARNESS_VERBOSE)
      console.log(`  [page:${message.type()}] ${text.slice(0, 400)}`)
  })
  page.on('requestfailed', (request) => {
    if (process.env.HARNESS_VERBOSE)
      console.log(`  [request-failed] ${request.url().slice(0, 160)} ${request.failure()?.errorText ?? ''}`)
  })
}

// ---------------------------------------------------------------------------
// The panel, as an API
// ---------------------------------------------------------------------------

/**
 * The harness lives in the page, so every read is an `evaluate`: returning the handle
 * itself would clone it, and functions do not survive a clone.
 */
class Panel {
  readonly page: Page

  constructor(page: Page) {
    this.page = page
  }

  ready(): Promise<boolean> {
    return this.page.evaluate(() => Boolean((window as unknown as { __onboarding?: { ready?: boolean } }).__onboarding?.ready))
  }

  steps(): Promise<HarnessStep[]> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.steps())
  }

  draft(): Promise<Partial<OnboardingV3DraftState>> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.draft())
  }

  cards(): Promise<HarnessCard[]> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.cards())
  }

  providers(): Promise<HarnessProvider[]> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.providers())
  }

  session(): Promise<HarnessSession | null> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.session())
  }

  events(): Promise<string[]> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.events.slice())
  }

  uncaught(): Promise<string[]> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.errors.slice())
  }

  consoleErrors(): Promise<string[]> {
    return this.page.evaluate(() => (window as unknown as { __onboarding: HarnessApi }).__onboarding.consoleErrors.slice())
  }

  translate(key: string): Promise<string> {
    return this.page.evaluate(
      k => (window as unknown as { __onboarding: HarnessApi }).__onboarding.translate(k),
      key,
    )
  }
}

/**
 * Open the host and wait for the panel to mount. Vite's dependency optimizer reloads the
 * page once when the import set changes, so a load landing on that reload is retried.
 */
async function openPanel(host: Host, options: { viewport?: { width: number, height: number } } = {}): Promise<Panel & { close: () => Promise<void> }> {
  // A context per scenario: storage is shared by origin, and a card one scenario commits
  // would otherwise be in the next scenario's store.
  const context = await host.browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 1000 },
    permissions: ['microphone'],
  })
  await blockExternalNetwork(context, offline.blocked)
  const page = await context.newPage()
  watchPage(page)
  const panel = new Panel(page)

  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`  [navigate] attempt ${attempt}`)
    await page.goto(host.origin, { waitUntil: 'domcontentloaded' })
    const ready = await page.waitForFunction(
      () => Boolean((window as unknown as { __onboarding?: { ready?: boolean } }).__onboarding?.ready),
      null,
      { timeout: 180_000 },
    ).then(() => true).catch(() => false)
    if (ready)
      return Object.assign(panel, { close: () => context.close() })
  }

  await context.close()
  throw new Error('the onboarding panel never mounted')
}

/** Every translated label the tour clicks, resolved from the panel's i18n instance. */
class Copy {
  private cache = new Map<string, string>()
  private panel: Panel

  constructor(panel: Panel) {
    this.panel = panel
  }

  async text(key: string): Promise<string> {
    if (!this.cache.has(key))
      this.cache.set(key, await this.panel.translate(key))
    return this.cache.get(key) ?? ''
  }
}

/** The step the panel itself says it is showing, read from the attribute it draws. */
function drawnStep(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector('[data-onboarding-step]')?.getAttribute('data-onboarding-step') ?? '')
}

function bodyText(page: Page): Promise<string> {
  return page.evaluate(() => document.body.innerText)
}

/** The button labels on screen, for a failure that has to explain itself. */
function visibleButtons(page: Page): Promise<string[]> {
  return page.evaluate(() => Array
    .from(document.querySelectorAll('button'))
    .filter(button => (button as HTMLElement).offsetParent !== null)
    .map(button => (button.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean))
}

/** Click rendered copy that is not a button of its own, such as a clickable card heading. */
async function clickText(page: Page, text: string): Promise<boolean> {
  const target = page.getByText(text, { exact: true }).first()
  if (!await target.isVisible().catch(() => false))
    return false
  await target.click({ timeout: 10_000 })
  return true
}

async function clickButton(page: Page, name: string, options: { exact?: boolean } = {}): Promise<boolean> {
  const button = page.getByRole('button', { name, exact: options.exact ?? false }).first()
  if (!await button.isVisible().catch(() => false))
    return false
  await button.click({ timeout: 10_000 })
  return true
}

async function waitForStep(page: Page, id: string, timeout = 60_000): Promise<boolean> {
  return page.waitForFunction(
    step => document.querySelector('[data-onboarding-step]')?.getAttribute('data-onboarding-step') === step,
    id,
    { timeout },
  ).then(() => true).catch(() => false)
}

/**
 * Leave one step the way a user would. The edge scenarios walk to a place of interest
 * rather than asserting every chapter on the way; that is the tour's job.
 */
async function stepForward(page: Page, copy: Copy, step: string): Promise<void> {
  if (step === 'welcome') {
    if (!await clickButton(page, await copy.text('onboarding.steps.welcome.actions.guidedSetup')))
      fail('welcome has no guided setup button')
    return
  }
  if (step === 'consciousness') {
    const skip = page.getByRole('button', { name: await copy.text('onboarding.shell.skip'), exact: true }).first()
    if (await skip.isVisible().catch(() => false)) {
      await skip.click()
      // A brain the draft already names advances straight away; an unchosen one is warned
      // first. Leaving must not depend on which state the step opened in.
      const anyway = page.getByRole('button', { name: 'Skip Anyway' })
      if (await anyway.isVisible({ timeout: 2_000 }).catch(() => false))
        await anyway.click()
      return
    }
  }
  if (step === 'hearing' && !await page.getByRole('button', { name: await copy.text('onboarding.shell.next'), exact: true }).first().isDisabled().catch(() => false)) {
    // Verified, so the primary button works.
  }
  else if (step === 'hearing') {
    if (!await clickButton(page, await copy.text('onboarding.shell.skip')))
      fail('hearing draws no skip')
    return
  }
  if (step === 'thinking') {
    // With a pacing profile on and an empty filler cache, the step asks before spending
    // requests; its own deferral is what lets the journey continue.
    if (!await clickButton(page, await copy.text('onboarding.shell.next')))
      fail('thinking has no continue button')
    const onDemand = page.getByRole('button', { name: /Generate On-Demand Later/i }).first()
    if (await onDemand.isVisible({ timeout: 3_000 }).catch(() => false))
      await onDemand.click()
    return
  }
  if (step === 'persona') {
    const cta = page.getByRole('button', { name: /^(Lock In|Next:|Continue)/ }).first()
    if (await cta.isVisible().catch(() => false)) {
      await cta.click()
      return
    }
  }
  if (!await clickButton(page, await copy.text('onboarding.shell.next')))
    fail(`${step} has no continue button: ${(await visibleButtons(page)).join(' | ')}`)
}

/** Walk to a step without asserting the chapters in between. */
async function advanceTo(page: Page, copy: Copy, target: string): Promise<void> {
  for (let step = 0; step < 25; step++) {
    const at = await drawnStep(page)
    if (at === target)
      return
    await stepForward(page, copy, at)
    const moved = await page.waitForFunction(
      previous => document.querySelector('[data-onboarding-step]')?.getAttribute('data-onboarding-step') !== previous,
      at,
      { timeout: 60_000 },
    ).then(() => true).catch(() => false)
    if (!moved)
      fail(`stuck on ${at} while walking to ${target}`)
  }
  fail(`never reached ${target}: still on ${await drawnStep(page)}`)
}

// ---------------------------------------------------------------------------
// Storage: the draft a previous run left
// ---------------------------------------------------------------------------

/** The key the draft store persists to; writing it is what a second run reads. */
const DRAFT_KEY = 'onboarding/v3-draft'

/** Load the host again over whatever storage holds, and wait for the panel to mount. */
async function remount(page: Page): Promise<boolean> {
  await page.reload({ waitUntil: 'domcontentloaded' })
  return page.waitForFunction(
    () => Boolean((window as unknown as { __onboarding?: { ready?: boolean } }).__onboarding?.ready),
    null,
    { timeout: 180_000 },
  ).then(() => true).catch(() => false)
}

/**
 * Put a draft where an earlier run would have left it and reload: the panel then mounts over
 * storage, the way a second launch does, instead of over state a test poked at runtime.
 */
async function seedDraft(page: Page, draft: Partial<OnboardingV3DraftState>): Promise<boolean> {
  await page.evaluate(
    ([key, value]: [string, string]) => localStorage.setItem(key, value),
    [DRAFT_KEY, JSON.stringify(draft)],
  )
  return remount(page)
}

/**
 * A chat provider this build ships, preferring one that answers over the network: seeding an
 * on-device engine would make its step wait for weights this host never downloads.
 */
async function seedableChatProvider(panel: Panel): Promise<HarnessProvider> {
  const chat = (await panel.providers()).filter(provider => provider.category === 'chat')
  const provider = chat.find(entry => entry.deployment === 'cloud' && entry.requiresCredentials)
    ?? chat.find(entry => entry.deployment === 'cloud')
    ?? chat[0]
  if (!provider)
    fail('this build ships no chat provider to seed a draft with')
  return provider
}

/** One row of the finale's readiness matrix, as the panel draws it. */
function finalePillar(page: Page, id: string): Promise<string> {
  return page.evaluate(
    pillar => document.querySelector(`[data-finale-pillar="${pillar}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    id,
  )
}

/** The Finale's one-line manifest (soul, vessel, brain, voice), as the panel draws it. */
function finaleManifest(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector('[data-finale-manifest]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '')
}

/**
 * The panel fills the window, so a viewport capture is the honest frame; a full-page one
 * also makes Chromium scroll a fixed-height app to "capture" it, which is how a scrolled
 * workspace ends up photographed as empty space.
 */
function screenshot(page: Page, name: string, options: { fullPage?: boolean } = {}): Promise<Buffer> {
  return page.screenshot({
    path: resolve(outputDir, `${name}.png`),
    fullPage: options.fullPage ?? true,
    animations: 'disabled',
  })
}

// ---------------------------------------------------------------------------
// Scenario: the guided journey, Welcome to Finale
// ---------------------------------------------------------------------------

/** One step of the journey, and what a user does to leave it. */
interface Leg {
  id: string
  /** Copy the step must draw, so a blank screen cannot pass. */
  titleKey?: string
  /** Literal heading copy, for a step that draws its title without a translation. */
  title?: string
  /** What the tour does here; it must be the interaction, not a shortcut. */
  act: (context: TourContext) => Promise<void>
}

interface TourContext {
  page: Page
  panel: Panel
  copy: Copy
}

function fail(message: string): never {
  throw new Error(message)
}

/**
 * The journey a `casual` draft resolves to on the web: its five modules are on, so the
 * hearing, speech, thinking, emotions, vision and memory chapters are in, and the host
 * chapter is the browser's only chance to point at a desktop.
 */
const CASUAL_JOURNEY = [
  'welcome',
  'triage',
  'host',
  'appearance',
  'experience',
  'profile',
  'vessel',
  'consciousness',
  'persona',
  'hearing',
  'speech',
  'thinking',
  'emotions',
  'vision',
  'memory',
  'finale',
]

/** The same draft after the Swiss Army archetype: every modular chapter joins. */
const SWISS_ARMY_JOURNEY = [
  'welcome',
  'triage',
  'host',
  'appearance',
  'experience',
  'profile',
  'vessel',
  'consciousness',
  'persona',
  'hearing',
  'speech',
  'thinking',
  'emotions',
  'vision',
  'proactivity',
  'artistry',
  'memory',
  'tools',
  'finale',
]

/** Choose the Swiss Army archetype and wait for the journey it implies. */
async function chooseSwissArmy(page: Page, copy: Copy): Promise<boolean> {
  const swissArmy = await copy.text('onboarding.steps.experience.archetypes.swiss-army.title')
  if (!await clickText(page, swissArmy))
    fail('experience has no Swiss Army card')
  return page.waitForFunction(
    expected => (window as unknown as { __onboarding: HarnessApi }).__onboarding.steps().map(step => step.id).join(',') === expected,
    SWISS_ARMY_JOURNEY.join(','),
    { timeout: 10_000 },
  ).then(() => true).catch(() => false)
}

const LEGS: Leg[] = [
  {
    id: 'welcome',
    titleKey: 'onboarding.steps.welcome.heroTitle',
    async act({ page, copy }) {
      const quickStart = await copy.text('onboarding.steps.welcome.actions.quickStart')
      const guided = await copy.text('onboarding.steps.welcome.actions.guidedSetup')
      const text = await bodyText(page)
      if (!text.includes(quickStart) || !text.includes(guided))
        fail(`welcome should offer both paths, drew: ${text.slice(0, 200)}`)
      if (!await clickButton(page, guided))
        fail(`guided setup button "${guided}" is not clickable`)
    },
  },
  {
    id: 'triage',
    titleKey: 'onboarding.steps.triage.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('triage has no continue button')
    },
  },
  {
    id: 'host',
    titleKey: 'onboarding.steps.host.title',
    async act({ page, copy }) {
      // The browser build is the only presenter, so this chapter exists here.
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('host has no continue button')
    },
  },
  {
    id: 'appearance',
    titleKey: 'onboarding.steps.appearance.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('appearance has no continue button')
    },
  },
  {
    id: 'experience',
    titleKey: 'onboarding.steps.experience.title',
    async act({ page, copy, panel }) {
      const before = (await panel.steps()).map(step => step.id)
      if (before.join(',') !== CASUAL_JOURNEY.join(','))
        fail(`casual draft pruned to ${before.join(',')}`)

      // The archetype cards are clickable panels rather than buttons, so the card heading
      // is what a test can aim at.
      const swissArmy = await copy.text('onboarding.steps.experience.archetypes.swiss-army.title')
      if (!await clickText(page, swissArmy))
        fail(`archetype card "${swissArmy}" is not clickable`)

      // The panel recomputes the journey from the archetype's module bundle.
      const after = await page.waitForFunction(
        expected => (window as unknown as { __onboarding: HarnessApi }).__onboarding.steps().map(step => step.id).join(',') === expected,
        SWISS_ARMY_JOURNEY.join(','),
        { timeout: 10_000 },
      ).then(() => true).catch(() => false)
      if (!after)
        fail(`swiss-army journey is ${(await panel.steps()).map(step => step.id).join(',')}`)

      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('experience has no continue button')
    },
  },
  {
    id: 'profile',
    titleKey: 'onboarding.steps.profile.title',
    async act({ page, copy, panel }) {
      const label = await copy.text('onboarding.steps.profile.userName.label')
      const input = page.getByLabel(label).first()
      if (!await input.isVisible().catch(() => false))
        fail(`profile name field "${label}" is not drawn`)
      await input.fill('Rin')
      await input.blur()
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('profile has no continue button')
      // The step writes through to the draft, which is what the finale commits.
      const draft = await panel.draft() as { userName?: string }
      if (draft.userName !== 'Rin')
        fail(`typed name did not reach the draft: ${JSON.stringify(draft.userName)}`)
    },
  },
  {
    id: 'vessel',
    titleKey: 'onboarding.steps.vessel.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('vessel has no continue button')
    },
  },
  {
    id: 'consciousness',
    titleKey: 'onboarding.steps.consciousness.title',
    async act({ page, copy, panel }) {
      // Nothing is preselected, so the step offers a skip and guards it behind a warning.
      const skip = page.getByRole('button', { name: await copy.text('onboarding.shell.skip'), exact: true }).first()
      if (!await skip.isVisible().catch(() => false))
        fail('consciousness draws no skip for an undecided brain')
      await skip.click()
      if (!await clickButton(page, 'Skip Anyway'))
        fail('the skip warning did not offer "Skip Anyway"')
      const draft = await panel.draft() as { llmProvider?: string }
      if (draft.llmProvider)
        fail(`consciousness preselected a provider: ${draft.llmProvider}`)
    },
  },
  {
    id: 'persona',
    titleKey: 'onboarding.steps.persona.title',
    async act({ page, panel }) {
      // The starter-card tab hands over with "Next: Hearing (STT)"; the creator tab asks to
      // lock a name in instead. Both are the step's own CTA.
      const cta = page.getByRole('button', { name: /^(Lock In|Next:)/ }).first()
      if (!await cta.isVisible().catch(() => false))
        fail(`persona draws no continue CTA: ${(await visibleButtons(page)).join(' | ')}`)
      await cta.click()
      const draft = await panel.draft() as { personaCardId?: string }
      if (!draft.personaCardId)
        fail('persona left the draft with no card')
    },
  },
  {
    id: 'hearing',
    titleKey: 'onboarding.steps.hearing.title',
    async act({ page, copy }) {
      // Nothing is verified without a spoken word, so Continue is disabled by design and
      // the skip is the honest way forward.
      const next = page.getByRole('button', { name: await copy.text('onboarding.shell.next'), exact: true }).first()
      if (!await next.isDisabled().catch(() => false))
        fail('hearing unlocked Continue without hearing anything')
      if (!await clickButton(page, await copy.text('onboarding.shell.skip')))
        fail('hearing draws no skip')
    },
  },
  {
    id: 'speech',
    titleKey: 'onboarding.steps.speech.title',
    async act({ page, copy, panel }) {
      const draft = await panel.draft() as { ttsProvider?: string }
      if (draft.ttsProvider)
        fail(`speech preselected a provider: ${draft.ttsProvider}`)
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('speech has no continue button')
    },
  },
  {
    id: 'thinking',
    titleKey: 'onboarding.steps.thinking.title',
    async act({ page, copy }) {
      await stepForward(page, copy, 'thinking')
    },
  },
  {
    id: 'emotions',
    titleKey: 'onboarding.steps.emotions.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('emotions has no continue button')
    },
  },
  {
    id: 'vision',
    titleKey: 'onboarding.steps.vision.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('vision has no continue button')
    },
  },
  {
    id: 'proactivity',
    // Its heading is hard-coded English rather than a translation key, so the literal is
    // what a reader sees.
    title: 'Proactive Presence & Awareness',
    async act({ page }) {
      if (!await clickButton(page, 'Continue'))
        fail(`proactivity has no continue button: ${(await visibleButtons(page)).join(' | ')}`)
    },
  },
  {
    id: 'artistry',
    titleKey: 'onboarding.steps.artistry.title',
    async act({ page, copy, panel }) {
      const text = await bodyText(page)
      if (!text.includes('None (Disabled)'))
        fail('artistry draws no explicit off switch')
      // An unchosen provider is not a missing one: the step must not claim the build lacks
      // a provider it never named.
      if (text.includes('is installed in this build'))
        fail('artistry reports an unnamed provider as missing')
      const draft = await panel.draft() as { artistryProvider?: string }
      if (draft.artistryProvider)
        fail(`artistry preselected a provider: ${draft.artistryProvider}`)
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('artistry has no continue button')
    },
  },
  {
    id: 'memory',
    titleKey: 'onboarding.steps.memory.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('memory has no continue button')
    },
  },
  {
    id: 'tools',
    titleKey: 'onboarding.steps.tools.title',
    async act({ page, copy }) {
      if (!await clickButton(page, await copy.text('onboarding.shell.next')))
        fail('tools has no continue button')
    },
  },
  {
    id: 'finale',
    titleKey: 'onboarding.steps.finale.title',
    async act({ page, copy, panel }) {
      const launch = await copy.text('onboarding.steps.finale.launchButton')
      // Nothing is committed before the launch button is pressed.
      if (await panel.session())
        fail('a chat session existed before launch')
      if (!await clickButton(page, launch))
        fail(`finale draws no "${launch}" button`)

      // The atomic commit: a card, its Turn 0 session, and the finish event.
      const finished = await page.waitForFunction(
        () => (window as unknown as { __onboarding: HarnessApi }).__onboarding.events.includes('finish'),
        null,
        { timeout: 120_000 },
      ).then(() => true).catch(() => false)
      if (!finished)
        fail(`launch did not finish: ${(await bodyText(page)).slice(-400)}`)

      const cards = await panel.cards()
      if (cards.length !== 1)
        fail(`launch committed ${cards.length} cards`)
      const session = await panel.session()
      if (!session || session.messages < 2)
        fail(`launch committed no Turn 0 session: ${JSON.stringify(session)}`)
    },
  },
]

async function tourScenario(host: Host, offline: { blocked: string[] }): Promise<void> {
  console.log('\n[tour] guided setup, Welcome to Finale')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    // The panel starts where a first run starts, and it says so in the DOM.
    const startedOn = await waitForStep(page, 'welcome', 30_000)
    check('tour', 'the panel opens on Welcome', startedOn, await drawnStep(page))
    if (!startedOn)
      return

    for (const [index, leg] of LEGS.entries()) {
      const context: TourContext = { page, panel, copy }
      const at = `tour:${leg.id}`

      const title = leg.titleKey ? await copy.text(leg.titleKey) : leg.title
      if (title) {
        const text = await bodyText(page)
        if (!text.includes(title)) {
          check(at, `${leg.id} draws "${title}"`, false, text.slice(0, 300))
          return
        }
      }

      // The screenshot is the step as a user sees it, so it is taken before the leaving
      // click rather than after it.
      await page.waitForTimeout(900)
      await screenshot(page, `${String(index).padStart(2, '0')}-${leg.id}`)

      try {
        await leg.act(context)
      }
      catch (error) {
        check(at, `${leg.id} advances`, false, error instanceof Error ? error.message : String(error))
        console.log(`  [dump] step=${await drawnStep(page)} buttons=${(await visibleButtons(page)).join(' | ')}`)
        return
      }

      // Every leg but the last hands over to the next one in the resolved journey.
      const next = LEGS[index + 1]
      if (next) {
        const arrived = await waitForStep(page, next.id, 60_000)
        check(at, `${leg.id} hands over to ${next.id}`, arrived, arrived ? '' : `still on ${await drawnStep(page)}`)
        if (!arrived)
          return
      }
      else {
        check(at, 'the panel finished the journey', (await panel.events()).includes('finish'), (await panel.events()).join(','))
      }
    }

    const draft = await panel.draft() as Record<string, unknown>
    check(
      'tour',
      'the journey left one draft the finale could commit',
      draft.experienceArchetype === 'swiss-army' && draft.userName === 'Rin',
      `${draft.experienceArchetype}/${draft.userName}`,
    )
    const cards = await panel.cards()
    check('tour', 'the finale committed exactly one card', cards.length === 1, cards.map(card => card.name).join(', '))
    // The draft skipped the brain and chose no voice, and the manifest says so instead of
    // naming the model and voice it would have liked the user to have picked.
    const manifest = await finaleManifest(page)
    check(
      'tour',
      'the manifest invents neither a brain nor a voice',
      manifest.includes('Not configured') && !/af_bella|gpt-4o/.test(manifest),
      manifest,
    )
    const uncaught = (await panel.uncaught()).filter(line => !NETWORK_NOISE.test(line))
    check('tour', 'no uncaught error was raised while walking', uncaught.length === 0, uncaught.slice(0, 3).join(' | '))

    // Nothing the walkthrough needed lives on the network. What it did reach for is
    // reported rather than asserted: card artwork and one provider model list are drawn
    // from third-party origins, and their absence is cosmetic.
    const hosts = [...new Set(offline.blocked.map(url => new URL(url).hostname))].sort()
    console.log(`  [offline] ${offline.blocked.length} request(s) refused from ${hosts.join(', ') || 'no origin'}`)
    const consoleErrors = await panel.consoleErrors()
    console.log(`  [console] ${consoleErrors.length} error-level message(s)`)
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: the 60-second path
// ---------------------------------------------------------------------------

async function quickstartScenario(host: Host): Promise<void> {
  console.log('\n[quickstart] the fast path from Welcome')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    check('quickstart', 'the panel opens on Welcome', await waitForStep(page, 'welcome', 30_000))
    const quickStart = await copy.text('onboarding.steps.welcome.actions.quickStart')
    if (!await clickButton(page, quickStart)) {
      check('quickstart', `"${quickStart}" is clickable`, false)
      return
    }
    const mode = await page.evaluate(() => document.querySelector('[data-onboarding-mode]')?.getAttribute('data-onboarding-mode') ?? '')
    check('quickstart', 'the cockpit replaces the guided wizard', mode === 'quick-start', mode)
    // Its stepper is gone: the fast path owns the screen until it hands back.
    const stepper = await page.evaluate(() => Boolean(document.querySelector('[aria-label="Onboarding Progress"]')))
    check('quickstart', 'the guided stepper is hidden in the cockpit', !stepper)
    await screenshot(page, 'quickstart-cockpit')

    const back = /Full Setup|Guided/i
    const returned = await page.getByRole('button', { name: back }).first().isVisible().catch(() => false)
    check('quickstart', 'the cockpit offers a way back to the guided wizard', returned)

    // The cockpit is a second completion path: it commits on its own and asks the host to
    // finish, without ever visiting the finale.
    const launch = await copy.text('onboarding.quickStart.launch')
    if (!await clickButton(page, launch)) {
      check('quickstart', `"${launch}" is clickable`, false)
      return
    }
    const finished = await page.waitForFunction(
      () => (window as unknown as { __onboarding: HarnessApi }).__onboarding.events.includes('finish'),
      null,
      { timeout: 120_000 },
    ).then(() => true).catch(() => false)
    check('quickstart', 'the cockpit launch reports a finish to the host', finished, (await panel.events()).join(','))
    const cards = await panel.cards()
    check('quickstart', 'the cockpit launch committed exactly one card', cards.length === 1, cards.map(card => card.name).join(', '))

    const uncaught = (await panel.uncaught()).filter(line => !NETWORK_NOISE.test(line))
    check('quickstart', 'no uncaught error was raised', uncaught.length === 0, uncaught.slice(0, 3).join(' | '))
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: a draft an earlier run left half finished
// ---------------------------------------------------------------------------

/**
 * `swiss-army` with vision and tools never turned on: the journey has to follow the module
 * bundle the draft stores, not the archetype's preset.
 */
const PARTIAL_JOURNEY = [
  'welcome',
  'triage',
  'host',
  'appearance',
  'experience',
  'profile',
  'vessel',
  'consciousness',
  'persona',
  'hearing',
  'speech',
  'thinking',
  'emotions',
  'proactivity',
  'artistry',
  'memory',
  'finale',
]

/**
 * The shape a session that stopped halfway leaves: identity, persona, vessel and a brain are
 * answered; the ear, the voice and the artistry provider were never chosen. The brain comes
 * from the catalogue, so the fixture names no vendor.
 */
function partialDraft(brain: HarnessProvider): Partial<OnboardingV3DraftState> {
  return {
    architecture: 'local',
    experienceArchetype: 'swiss-army',
    modules: {
      hearing: true,
      speech: true,
      thinking: true,
      emotions: true,
      memory: true,
      vision: false,
      screen: false,
      proactivity: true,
      artistry: true,
      tools: false,
    },
    userName: 'Rin',
    userGender: 'female',
    companionName: 'Nova',
    personaCardId: 'aria',
    vesselDisplayModelId: 'preset-vrm-1',
    pacingPreset: 'snappy',
    llmProvider: brain.id,
    llmModel: 'draft-model',
  }
}

/**
 * A second launch over storage an interrupted run wrote. The point is every seam the gap
 * crosses: the journey (from the stored bundle), the step that draws a stored value, the
 * step that has no value to draw, and the commit that has to report the gap honestly.
 */
async function partialScenario(host: Host): Promise<void> {
  console.log('\n[partial] a draft an earlier run left half finished')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    const brain = await seedableChatProvider(panel)
    check('partial', 'the host mounts over a stored draft', await seedDraft(page, partialDraft(brain)))

    const draft = await panel.draft() as { experienceArchetype?: string, userName?: string }
    check(
      'partial',
      'the stored answers are the ones the panel holds',
      draft.userName === 'Rin' && draft.experienceArchetype === 'swiss-army',
      JSON.stringify({ userName: draft.userName, archetype: draft.experienceArchetype }),
    )
    const journey = (await panel.steps()).map(step => step.id)
    check('partial', 'the journey follows the stored module bundle', journey.join(',') === PARTIAL_JOURNEY.join(','), journey.join(','))
    check('partial', 'a second launch still opens on Welcome', await waitForStep(page, 'welcome', 30_000), await drawnStep(page))

    await advanceTo(page, copy, 'profile')
    const nameLabel = await copy.text('onboarding.steps.profile.userName.label')
    const drawn = await page.getByLabel(nameLabel).first().inputValue().catch(() => '')
    check('partial', 'the profile draws the stored name', drawn === 'Rin', drawn || '(no field)')

    // Leaving a step that already has a brain: no warning, and nothing rewritten.
    await advanceTo(page, copy, 'consciousness')
    check('partial', 'the brain chapter opens over the stored provider', await waitForStep(page, 'consciousness', 30_000), await drawnStep(page))
    await stepForward(page, copy, 'consciousness')
    check('partial', 'the brain chapter hands over to the persona', await waitForStep(page, 'persona', 60_000), await drawnStep(page))
    const kept = await panel.draft() as { llmModel?: string, llmProvider?: string }
    check(
      'partial',
      'visiting the step keeps the brain the draft already had',
      kept.llmProvider === brain.id && kept.llmModel === 'draft-model',
      `${kept.llmProvider}/${kept.llmModel}`,
    )

    await advanceTo(page, copy, 'finale')
    check('partial', 'the finale opens over the same draft', await waitForStep(page, 'finale', 60_000), await drawnStep(page))

    const brainRow = await finalePillar(page, 'consciousness')
    check('partial', 'the matrix names the stored brain', brainRow.includes('draft-model') && brainRow.includes(brain.id), brainRow)
    const manifest = await finaleManifest(page)
    check(
      'partial',
      'the manifest shows the stored brain and no invented voice',
      manifest.includes('draft-model') && manifest.includes('No voice') && !manifest.includes('af_bella'),
      manifest,
    )
    const voiceRow = await finalePillar(page, 'speech')
    check('partial', 'an unchosen voice is reported, not invented', /No voice|Not configured/.test(voiceRow), voiceRow)
    const hearingRow = await finalePillar(page, 'hearing')
    check('partial', 'an unchosen ear is reported too', hearingRow.includes('Not configured'), hearingRow)
    const artistryRow = await finalePillar(page, 'artistry')
    check('partial', 'an unchosen artistry provider is reported', artistryRow.includes('Not configured'), artistryRow)

    const launch = await copy.text('onboarding.steps.finale.launchButton')
    await screenshot(page, 'partial-finale')
    if (!await clickButton(page, launch))
      fail(`finale draws no "${launch}" button`)
    const finished = await page.waitForFunction(
      () => (window as unknown as { __onboarding: HarnessApi }).__onboarding.events.includes('finish'),
      null,
      { timeout: 120_000 },
    ).then(() => true).catch(() => false)
    check('partial', 'a half-finished draft still reaches the stage', finished, (await panel.events()).join(','))

    const cards = await panel.cards()
    check('partial', 'it committed exactly one card', cards.length === 1, cards.map(card => card.name).join(', '))
    check(
      'partial',
      'the committed card keeps the stored brain',
      cards[0]?.brain.provider === brain.id && cards[0]?.brain.model === 'draft-model',
      JSON.stringify(cards[0]?.brain),
    )
    // An unchosen voice becomes silence, which is a provider, rather than a guess.
    check(
      'partial',
      'the unchosen voice commits as silence',
      Boolean(cards[0]) && cards[0].voice.provider !== '' && cards[0].voice.model === '',
      JSON.stringify(cards[0]?.voice),
    )
    const session = await panel.session()
    check('partial', 'the commit seeded Turn 0 for the new companion', Boolean(session) && session!.messages >= 2, JSON.stringify(session))

    const uncaught = (await panel.uncaught()).filter(line => !NETWORK_NOISE.test(line))
    check('partial', 'no uncaught error was raised', uncaught.length === 0, uncaught.slice(0, 3).join(' | '))
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: the fast path over a draft an earlier run left
// ---------------------------------------------------------------------------

/**
 * The 60-second cockpit re-reads the same draft. What it must not do is start over: the name,
 * the companion and the brain the user already answered have to be the ones it commits.
 */
async function cockpitPartialScenario(host: Host): Promise<void> {
  console.log('\n[cockpit-partial] the fast path over a draft an earlier run left')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    const brain = await seedableChatProvider(panel)
    check('cockpit-partial', 'the host mounts over a stored draft', await seedDraft(page, partialDraft(brain)))

    const quickStart = await copy.text('onboarding.steps.welcome.actions.quickStart')
    if (!await clickButton(page, quickStart)) {
      check('cockpit-partial', `"${quickStart}" is clickable`, false)
      return
    }
    const mode = await page.evaluate(() => document.querySelector('[data-onboarding-mode]')?.getAttribute('data-onboarding-mode') ?? '')
    check('cockpit-partial', 'the cockpit opens over the stored draft', mode === 'quick-start', mode)

    const values = await page.evaluate(() => Array.from(document.querySelectorAll('input')).map(input => input.value))
    check('cockpit-partial', 'the cockpit draws the stored name', values.includes('Rin'), values.join(' | ').slice(0, 120))
    check('cockpit-partial', 'the cockpit draws the stored companion', values.includes('Nova'), values.join(' | ').slice(0, 120))

    const launch = await copy.text('onboarding.quickStart.launch')
    if (!await clickButton(page, launch)) {
      check('cockpit-partial', `"${launch}" is clickable`, false)
      return
    }
    const finished = await page.waitForFunction(
      () => (window as unknown as { __onboarding: HarnessApi }).__onboarding.events.includes('finish'),
      null,
      { timeout: 120_000 },
    ).then(() => true).catch(() => false)
    check('cockpit-partial', 'the cockpit completes over the stored choices', finished, (await panel.events()).join(','))

    const cards = await panel.cards()
    check('cockpit-partial', 'it committed exactly one card', cards.length === 1, cards.map(card => card.name).join(', '))
    check(
      'cockpit-partial',
      'the committed card keeps the stored brain',
      cards[0]?.brain.provider === brain.id && cards[0]?.brain.model === 'draft-model',
      JSON.stringify(cards[0]?.brain),
    )
    // Memory was on and nothing was voiced: the commit keeps the first and binds the second.
    check(
      'cockpit-partial',
      'the unchosen voice commits as silence',
      Boolean(cards[0]) && cards[0].voice.provider !== '' && cards[0].voice.model === '',
      JSON.stringify(cards[0]?.voice),
    )

    const uncaught = (await panel.uncaught()).filter(line => !NETWORK_NOISE.test(line))
    check('cockpit-partial', 'no uncaught error was raised', uncaught.length === 0, uncaught.slice(0, 3).join(' | '))
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenarios: drafts written by an older or thinner build
// ---------------------------------------------------------------------------

/** The journey the retired `performer` bundle resolves to once the migration has run. */
const LEGACY_JOURNEY = [
  'welcome',
  'triage',
  'host',
  'appearance',
  'experience',
  'profile',
  'vessel',
  'consciousness',
  'persona',
  'hearing',
  'speech',
  'thinking',
  'emotions',
  'vision',
  'proactivity',
  'memory',
  'finale',
]

/**
 * Drafts the store's own migration has to carry: one that remembers only a name, one written
 * before the sensory module was split and the `performer` archetype retired, and one whose
 * remaining values must survive that rewrite untouched.
 */
async function legacyScenario(host: Host): Promise<void> {
  console.log('\n[legacy] older and thinner drafts still resolve')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    // 1. A draft that remembers only a name.
    check('legacy', 'a draft with only a name mounts', await seedDraft(page, { userName: 'Rin' }))
    let draft = await panel.draft() as Record<string, any>
    let journey = (await panel.steps()).map(step => step.id)
    check('legacy', 'it keeps the name it has', draft.userName === 'Rin', String(draft.userName))
    check('legacy', 'its missing bundle comes from the default archetype', journey.join(',') === CASUAL_JOURNEY.join(','), journey.join(','))
    check('legacy', 'its missing persona falls back to the preset', draft.personaCardId === 'default', String(draft.personaCardId))

    // 2. A draft from before the sensory module was split, naming the retired archetype.
    check('legacy', 'a pre-split draft mounts', await seedDraft(page, {
      experienceArchetype: 'performer',
      modules: { hearing: true, speech: true, thinking: true, emotions: true, memory: true, vision: true, sensory: true, tools: false },
    }))
    draft = await panel.draft() as Record<string, any>
    journey = (await panel.steps()).map(step => step.id)
    check('legacy', 'the retired archetype resolves to the one that replaced it', draft.experienceArchetype === 'swiss-army', String(draft.experienceArchetype))
    check(
      'legacy',
      'the old sensory flag becomes screen and proactivity',
      draft.modules?.screen === true && draft.modules?.proactivity === true,
      JSON.stringify({ screen: draft.modules?.screen, proactivity: draft.modules?.proactivity }),
    )
    check('legacy', 'the journey gains the chapter the split added', journey.join(',') === LEGACY_JOURNEY.join(','), journey.join(','))

    const guided = await copy.text('onboarding.steps.welcome.actions.guidedSetup')
    if (!await clickButton(page, guided))
      fail('a migrated draft draws no guided setup button')
    check('legacy', 'a migrated draft still walks', await waitForStep(page, 'triage', 60_000), await drawnStep(page))

    // 3. Values the draft already had have to survive the rewrite.
    check('legacy', 'a draft with a stored vessel mounts', await seedDraft(page, {
      experienceArchetype: 'performer',
      vesselDisplayModelId: 'preset-vrm-2',
      modules: { hearing: true, speech: true, thinking: true, emotions: true, memory: true, vision: true, screen: false, proactivity: false, artistry: false, tools: false },
    }))
    draft = await panel.draft() as Record<string, any>
    check('legacy', 'a stored vessel survives migration', draft.vesselDisplayModelId === 'preset-vrm-2', String(draft.vesselDisplayModelId))
    check('legacy', 'the retired archetype is rewritten, not kept', draft.experienceArchetype === 'swiss-army', String(draft.experienceArchetype))

    const uncaught = (await panel.uncaught()).filter(line => !NETWORK_NOISE.test(line))
    check('legacy', 'no uncaught error was raised', uncaught.length === 0, uncaught.slice(0, 3).join(' | '))
  }
  finally {
    await panel.close()
  }
}

/**
 * Providers are plugins, so a draft can name one this build does not ship. The panel must
 * draw the chapters anyway, keep the stored strings, and say which provider is missing
 * instead of quietly substituting one.
 */
async function staleScenario(host: Host): Promise<void> {
  console.log('\n[stale] a draft naming providers this build does not ship')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    const mounted = await seedDraft(page, {
      experienceArchetype: 'swiss-army',
      modules: {
        hearing: false,
        speech: true,
        thinking: true,
        emotions: true,
        memory: true,
        vision: false,
        screen: false,
        proactivity: false,
        artistry: true,
        tools: false,
      },
      userName: 'Rin',
      llmProvider: 'ghost-mind',
      llmModel: 'ghost-model',
      ttsProvider: 'ghost-voice',
      ttsModel: 'ghost-tts',
      artistryProvider: 'ghost-art',
    })
    check('stale', 'the host mounts over providers this build does not ship', mounted)
    const journey = (await panel.steps()).map(step => step.id)
    check(
      'stale',
      'the journey still resolves',
      ['consciousness', 'speech', 'artistry'].every(id => journey.includes(id)),
      journey.join(','),
    )

    await advanceTo(page, copy, 'consciousness')
    check('stale', 'the brain chapter opens on a provider that is gone', await waitForStep(page, 'consciousness', 30_000), await drawnStep(page))
    await stepForward(page, copy, 'consciousness')
    check('stale', 'the brain chapter still hands over', await waitForStep(page, 'persona', 60_000), await drawnStep(page))
    const kept = await panel.draft() as { llmModel?: string, llmProvider?: string }
    check('stale', 'the missing provider is kept, not blanked', kept.llmProvider === 'ghost-mind' && kept.llmModel === 'ghost-model', `${kept.llmProvider}/${kept.llmModel}`)

    // A provider this build does not ship has no voices to list; asking is a gap, not a crash.
    await advanceTo(page, copy, 'speech')
    check('stale', 'the speech chapter opens on a voice that is gone', await waitForStep(page, 'speech', 30_000), await drawnStep(page))
    await page.waitForTimeout(1_000)
    const voiceErrors = (await panel.consoleErrors()).filter(line => line.includes('Error fetching voices'))
    check('stale', 'a missing voice engine is a gap, not an error', voiceErrors.length === 0, voiceErrors.slice(0, 2).join(' | '))
    await screenshot(page, 'stale-speech')

    // A named provider the build does not have is a different state from an unchosen one.
    await advanceTo(page, copy, 'artistry')
    const artistry = await bodyText(page)
    check('stale', 'the artistry chapter names the provider it cannot find', artistry.includes('ghost-art') && artistry.includes('is installed in this build'), artistry.slice(0, 200))
    await screenshot(page, 'stale-artistry')

    await advanceTo(page, copy, 'finale')
    check('stale', 'the finale opens', await waitForStep(page, 'finale', 60_000), await drawnStep(page))
    const brainRow = await finalePillar(page, 'consciousness')
    check('stale', 'the matrix shows the provider the draft names', brainRow.includes('ghost-model') && brainRow.includes('ghost-mind'), brainRow)

    const launch = await copy.text('onboarding.steps.finale.launchButton')
    if (!await clickButton(page, launch))
      fail(`finale draws no "${launch}" button`)
    const finished = await page.waitForFunction(
      () => (window as unknown as { __onboarding: HarnessApi }).__onboarding.events.includes('finish'),
      null,
      { timeout: 120_000 },
    ).then(() => true).catch(() => false)
    check('stale', 'the launch completes over the stale draft', finished, (await panel.events()).join(','))

    const cards = await panel.cards()
    check('stale', 'it committed exactly one card', cards.length === 1, cards.map(card => card.name).join(', '))
    // The two bindings disagree on what a missing provider means, and the card records both
    // answers: speech falls back to silence, the mind is carried as the draft named it.
    check(
      'stale',
      'a missing voice is bound to silence',
      Boolean(cards[0]) && cards[0].voice.provider !== '' && cards[0].voice.model === '',
      JSON.stringify(cards[0]?.voice),
    )
    check(
      'stale',
      'a missing mind is carried as the draft named it',
      cards[0]?.brain.provider === 'ghost-mind' && cards[0]?.brain.model === 'ghost-model',
      JSON.stringify(cards[0]?.brain),
    )

    const uncaught = (await panel.uncaught()).filter(line => !NETWORK_NOISE.test(line))
    check('stale', 'no uncaught error was raised', uncaught.length === 0, uncaught.slice(0, 3).join(' | '))
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: back navigation and a reload
// ---------------------------------------------------------------------------

/**
 * Two things a walkthrough cannot show: that Back re-mounts a step with the draft's values,
 * and that a reload re-opens the wizard with the draft intact. The step itself is not
 * persisted — a first run always starts at Welcome — so the name can only come from storage.
 */
async function resumeScenario(host: Host): Promise<void> {
  console.log('\n[resume] Back re-mounts from the draft, and a reload keeps it')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    await advanceTo(page, copy, 'experience')
    check('resume', 'the Swiss Army archetype widens the journey', await chooseSwissArmy(page, copy))

    await advanceTo(page, copy, 'profile')
    const nameLabel = await copy.text('onboarding.steps.profile.userName.label')
    const input = page.getByLabel(nameLabel).first()
    if (!await input.isVisible().catch(() => false))
      fail(`profile draws no name field "${nameLabel}"`)
    await input.fill('Rin')
    await input.blur()
    await clickButton(page, await copy.text('onboarding.shell.next'))
    const atVessel = await waitForStep(page, 'vessel', 60_000)
    check('resume', 'the walk reached the vessel chapter', atVessel, await drawnStep(page))

    // Back re-mounts the previous step; the name can only come from the draft.
    await clickButton(page, await copy.text('onboarding.shell.previous'), { exact: true })
    const backAtProfile = await waitForStep(page, 'profile', 30_000)
    check('resume', 'Back returns to the previous chapter', backAtProfile, await drawnStep(page))
    const keptName = await page.getByLabel(nameLabel).first().inputValue().catch(() => '')
    check('resume', 'the typed value survived leaving and re-entering the step', keptName === 'Rin', keptName)

    // A reload opens a fresh panel over the same draft.
    const reopened = await remount(page)
    check('resume', 'the host mounts again after a reload', reopened)
    if (!reopened)
      return

    const draft = await panel.draft() as { userName?: string, experienceArchetype?: string }
    check(
      'resume',
      'the draft survived the reload',
      draft.userName === 'Rin' && draft.experienceArchetype === 'swiss-army',
      JSON.stringify({ userName: draft.userName, archetype: draft.experienceArchetype }),
    )
    check('resume', 'a reload starts the wizard at Welcome again', await waitForStep(page, 'welcome', 60_000), await drawnStep(page))

    await advanceTo(page, copy, 'profile')
    const prefilled = await page.getByLabel(nameLabel).first().inputValue().catch(() => '')
    check('resume', 'the step draws the stored name', prefilled === 'Rin', prefilled)
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: navigation follows the pruned journey
// ---------------------------------------------------------------------------

/**
 * The journey is an array the panel filters, and the stepper, the footer and the persona
 * CTA all have to read it rather than a fixed index. Turning hearing and speech off from
 * the step that owns the module bundle is the cheapest way to prove that.
 */
async function pruneScenario(host: Host): Promise<void> {
  console.log('\n[prune] chapters follow the module bundle, not step indices')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    await advanceTo(page, copy, 'experience')
    const wide = await chooseSwissArmy(page, copy)
    const wideIds = (await panel.steps()).map(step => step.id)
    check(
      'prune',
      'the Swiss Army archetype offers every chapter',
      wide && wideIds.join(',') === SWISS_ARMY_JOURNEY.join(','),
      wideIds.join(','),
    )

    const drawerToggle = await copy.text('onboarding.steps.experience.customizeModules')
    if (!await clickText(page, drawerToggle))
      fail(`experience draws no "${drawerToggle}" toggle`)
    const hearingToggle = 'Voice Input (Hearing)'
    const speechToggle = 'Neural Voice'
    if (!await clickText(page, hearingToggle))
      fail(`the module drawer draws no "${hearingToggle}" toggle`)
    if (!await clickText(page, speechToggle))
      fail(`the module drawer draws no "${speechToggle}" toggle`)

    const pruned = await page.waitForFunction(
      () => {
        const ids = (window as unknown as { __onboarding: HarnessApi }).__onboarding.steps().map(step => step.id)
        return !ids.includes('hearing') && !ids.includes('speech')
      },
      null,
      { timeout: 10_000 },
    ).then(() => true).catch(() => false)
    const modules = (await panel.draft() as { modules?: Record<string, boolean> }).modules
    check('prune', 'turning the modules off prunes their chapters', pruned, JSON.stringify(modules))

    // Everything between here and persona is independent of the two modules.
    await advanceTo(page, copy, 'persona')
    const cta = page.getByRole('button', { name: /^(Lock In|Next:|Continue)/ }).first()
    const ctaText = ((await cta.textContent().catch(() => '')) ?? '').trim()
    check(
      'prune',
      'the persona CTA names a chapter that still exists',
      ctaText.includes('Thinking') && !ctaText.includes('Hearing'),
      ctaText,
    )

    await cta.click()
    check('prune', 'Continue skips the pruned chapters', await waitForStep(page, 'thinking', 60_000), await drawnStep(page))
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: the phone viewport
// ---------------------------------------------------------------------------

/** The pocket build renders the same panel at 390×844; it must fit and still advance. */
async function narrowScenario(host: Host): Promise<void> {
  console.log('\n[narrow] the panel at phone width')
  const panel = await openPanel(host, { viewport: { width: 390, height: 844 } })
  const { page } = panel
  const copy = new Copy(panel)

  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  try {
    check('narrow', 'the panel opens on Welcome at phone width', await waitForStep(page, 'welcome', 30_000), await drawnStep(page))
    await page.waitForTimeout(600)
    check('narrow', 'Welcome fits the phone width', await overflow() <= 1, `${await overflow()}px past the viewport`)
    await screenshot(page, 'narrow-welcome', { fullPage: false })

    if (!await clickButton(page, await copy.text('onboarding.steps.welcome.actions.guidedSetup')))
      fail('Welcome draws no guided setup button at phone width')
    const atTriage = await waitForStep(page, 'triage', 60_000)
    check('narrow', 'the wizard advances at phone width', atTriage, await drawnStep(page))
    await page.waitForTimeout(600)
    check('narrow', 'Triage fits the phone width', await overflow() <= 1, `${await overflow()}px past the viewport`)

    // The two paths stack instead of sitting side by side, which pushes the footer below
    // the fold: the workspace has to be the thing that scrolls, and the footer has to be
    // reachable inside it.
    const localTitle = await copy.text('onboarding.steps.triage.local.title')
    const drawn = await page.getByText(localTitle, { exact: false }).first().count() > 0
    check('narrow', 'the stacked path cards are drawn at phone width', drawn, localTitle)
    const workspace = await page.evaluate(() => {
      const main = document.querySelector('[data-onboarding-step] main')
      if (!main)
        return null
      return { clientHeight: main.clientHeight, scrollHeight: main.scrollHeight, overflowY: getComputedStyle(main).overflowY }
    })
    check(
      'narrow',
      'the workspace scrolls rather than clipping the chapter',
      Boolean(workspace) && workspace!.scrollHeight > workspace!.clientHeight && workspace!.overflowY === 'auto',
      JSON.stringify(workspace),
    )

    // The artifact is the chapter as it opens on a phone, before any scroll.
    await screenshot(page, 'narrow-triage', { fullPage: false })

    const footer = page.getByRole('button', { name: await copy.text('onboarding.shell.next'), exact: true }).first()
    await footer.scrollIntoViewIfNeeded()
    const box = await footer.boundingBox()
    check(
      'narrow',
      'the footer comes into view when the workspace scrolls',
      Boolean(box) && box!.y >= 0 && box!.y + box!.height <= 844,
      JSON.stringify(box),
    )
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Scenario: leaving the wizard without finishing
// ---------------------------------------------------------------------------

/**
 * Both ways out must reach the host as an event and commit nothing: the header's close, and
 * Welcome's two-step "Setup Later". A first run that is dismissed early must leave no card.
 */
async function abandonScenario(host: Host): Promise<void> {
  console.log('\n[abandon] leaving the wizard commits nothing')
  const panel = await openPanel(host)
  const { page } = panel
  const copy = new Copy(panel)

  try {
    check('abandon', 'the panel opens on Welcome', await waitForStep(page, 'welcome', 30_000))

    await page.getByTitle(await copy.text('onboarding.shell.closeSetup')).click()
    await page.waitForTimeout(500)
    const afterClose = await panel.events()
    check('abandon', 'the header close asks the host to close', afterClose.includes('close'), afterClose.join(','))
    check('abandon', 'closing committed nothing', (await panel.cards()).length === 0 && !await panel.session())

    await clickButton(page, await copy.text('onboarding.steps.welcome.actions.setupLater'))
    const dialogTitle = await copy.text('onboarding.steps.welcome.dialog.savedTitle')
    const asked = await page.getByText(dialogTitle, { exact: false }).first().isVisible().catch(() => false)
    check('abandon', 'Setup Later asks before dismissing the wizard', asked, dialogTitle)

    await clickButton(page, await copy.text('onboarding.steps.welcome.dialog.closeToTray'))
    await page.waitForTimeout(500)
    const events = await panel.events()
    check(
      'abandon',
      'dismissing it reports a skip and a close',
      events.includes('skip') && events.filter(event => event === 'close').length >= 2,
      events.join(','),
    )
    await screenshot(page, 'abandon-welcome')
  }
  finally {
    await panel.close()
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const requested = process.argv.slice(2).filter(arg => !arg.startsWith('-'))
const scenarios = requested.length
  ? requested
  : ['tour', 'quickstart', 'partial', 'cockpit-partial', 'legacy', 'stale', 'resume', 'prune', 'narrow', 'abandon']

await mkdir(outputDir, { recursive: true })

const host = await startHost()

console.log(`host:      ${host.origin}`)
console.log(`scenarios: ${scenarios.join(', ')}`)

try {
  if (scenarios.includes('tour'))
    await tourScenario(host, offline)
  if (scenarios.includes('quickstart'))
    await quickstartScenario(host)
  if (scenarios.includes('partial'))
    await partialScenario(host)
  if (scenarios.includes('cockpit-partial'))
    await cockpitPartialScenario(host)
  if (scenarios.includes('legacy'))
    await legacyScenario(host)
  if (scenarios.includes('stale'))
    await staleScenario(host)
  if (scenarios.includes('resume'))
    await resumeScenario(host)
  if (scenarios.includes('prune'))
    await pruneScenario(host)
  if (scenarios.includes('narrow'))
    await narrowScenario(host)
  if (scenarios.includes('abandon'))
    await abandonScenario(host)
}
catch (error) {
  // Write the summary even when a scenario throws.
  console.error(`\n[harness] scenario failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 1
}
finally {
  await host.close()
}

const failed = checks.filter(entry => !entry.ok)
const summary = {
  generatedAt: new Date().toISOString(),
  host: host.origin,
  blockedRequests: offline.blocked,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
}
await writeFile(resolve(outputDir, 'summary.json'), JSON.stringify(summary, null, 2))

console.log(`\n${summary.passed}/${checks.length} checks passed`)
if (failed.length) {
  console.log(`\n${failed.length} failed:`)
  for (const entry of failed)
    console.log(`  [${entry.scenario}] ${entry.name}${entry.detail ? `  — ${entry.detail}` : ''}`)
  process.exitCode = 1
}
