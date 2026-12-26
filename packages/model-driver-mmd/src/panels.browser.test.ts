/**
 * The MMD settings panels, rendered for real in Chromium.
 *
 * The driver's shipped Appearance, Capabilities and Motion Vue components mount against the
 * contract's `HostServices` (in-memory storage and live values), the driver's own locale
 * records and the shared `@proj-airi/ui` primitives. No app shell, Pinia store or Electron
 * window rides along, so a broken panel style or missing primitive fails the computed-style
 * gate before the screenshots are written.
 *
 * Screenshots are review evidence, not golden-image diffs. They land in the package's ignored
 * `src/artifacts/`. The lane renders dark by default; set `VITE_MMD_COLOR_SCHEME=light` to
 * capture the light-mode counterparts.
 */

import type {
  HostLogger,
  HostServices,
  HostStorageInterface,
  ModelDriverPanelProps,
} from '@proj-airi/stage-renderer-sdk'
import type { App, Component } from 'vue'
import type { LocaleMessages } from 'vue-i18n'

import type { StoredMMD, StoredMMDProfile } from './storage'

import {
  ContractFailureCode,
  HostWindowKind,
  MODEL_DRIVER_CONTRACT_VERSION,
  ModelDriverPanelHostSurface,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

import driverLocales from './locales'
import MMDAppearancePanel from './panels/MMDAppearancePanel.vue'
import MMDCapabilitiesPanel from './panels/MMDCapabilitiesPanel.vue'
import MMDMotionPanel from './panels/MMDMotionPanel.vue'
import MMDPromptPanel from './panels/MMDPromptPanel.vue'
import MMDRenderPanel from './panels/MMDRenderPanel.vue'
import MMDStudioPanel from './panels/MMDStudioPanel.vue'

import { MMD_DRIVER_ID } from './manifest'
import { mmdPreviewState } from './panels/preview-context'
import { publishMMDPrompt, readStoredPrompt } from './prompt'
import { DEFAULT_VIEW_SETTINGS, VIEW_SETTINGS_KEY } from './settings'
import { listMotionRecords, modelProfileKey, modelRecordKey, motionRecordKey, profileBodyLiveKey, readModelRecord, readProfile } from './storage'

import '@fontsource-variable/dm-sans/index.css'
import '@unocss/reset/tailwind.css'

const MODEL_ID = 'miku-default'
const PROFILE_ID = 'default'
const visualScheme = import.meta.env.VITE_MMD_COLOR_SCHEME === 'light'
  ? 'light'
  : 'dark'

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  messages: { en: driverLocales.en as LocaleMessages<object> },
})

const quiet: HostLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

function createMemoryStorage(): HostStorageInterface {
  const values = new Map<string, unknown>()
  return {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async <T>(key: string, value: T) => {
      values.set(key, value)
    },
    getBytes: async () => undefined,
    setBytes: async () => {},
    remove: async (key: string) => {
      values.delete(key)
    },
    keys: async () => [
      ...values.keys(),
    ],
    watch: () => () => {},
  }
}

function createServices(storage: HostStorageInterface): HostServices {
  const live = new Map<string, unknown>()
  const liveWatchers = new Map<string, Set<(value: unknown) => void>>()
  const fire = (key: string) => {
    liveWatchers.get(key)?.forEach(handler => handler(live.get(key)))
  }

  return {
    modelDriverId: MMD_DRIVER_ID,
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
        const set = liveWatchers.get(key) ?? new Set<(value: unknown) => void>()
        set.add(handler as (value: unknown) => void)
        liveWatchers.set(key, set)
        return () => set.delete(handler as (value: unknown) => void)
      },
      sync: () => {},
    },
    prompt: {
      publish: () => {},
      onResolution: () => () => {},
    },
    cues: {
      send: async () => ({
        ok: false,
        error: {
          code: ContractFailureCode.INVALID_ENVELOPE,
          message: 'The MMD panel lane has no mount attached',
        },
      }),
      subscribe: () => () => {},
    },
    pointer: {
      subscribe: () => () => {},
    },
    theme: {
      accentHue: 220.44,
      isDark: visualScheme === 'dark',
      onChange: () => () => {},
    },
    ui: {
      toast: () => {},
    },
    i18n: {
      t: (key, params) => i18n.global.t(key, params ?? {}),
      locale: 'en',
    },
    runtime: {
      windowKind: HostWindowKind.SETTINGS,
      debug: {},
    },
  }
}

let services: HostServices
let panelProps: ModelDriverPanelProps
let app: App | undefined
let rootElement: HTMLElement | undefined
let mmdRecord: StoredMMD

const BASE_PANELS: Component[] = [
  MMDAppearancePanel,
  MMDCapabilitiesPanel,
  MMDMotionPanel,
]

const text = () => rootElement?.textContent ?? ''

function panelFor(title: string): HTMLElement | undefined {
  const heading = [
    ...(rootElement?.querySelectorAll('h2') ?? []),
  ]
    .find(element => element.textContent?.trim() === title)
  return heading?.closest<HTMLElement>('section') ?? undefined
}

function mountPanels(...panels: Component[]): void {
  app?.unmount()
  rootElement?.remove()
  rootElement = document.createElement('div')
  rootElement.id = 'model-driver-panel-e2e'
  rootElement.className = 'w-[520px] bg-neutral-100 p-6 font-sans text-neutral-800 antialiased dark:bg-neutral-950 dark:text-neutral-100'
  document.body.append(rootElement)

  const mounted = createApp({
    render: () => h('div', { class: 'mx-auto w-full max-w-[440px] flex flex-col gap-4' }, (panels.length > 0
      ? panels
      : BASE_PANELS).map(component => h(component, panelProps))),
  })
  mounted.use(i18n)
  mounted.mount(rootElement)
  app = mounted
}

async function capturePanels(filename: string): Promise<void> {
  const element = rootElement!
  await page.viewport(540, Math.max(900, Math.ceil(element.scrollHeight)))
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  await page.screenshot({ element, path: `artifacts/${filename}` })
}

beforeAll(async () => {
  await page.viewport(540, 1200)
  document.documentElement.style.colorScheme = visualScheme
  document.body.style.margin = '0'
  document.body.style.background = visualScheme === 'dark'
    ? 'rgb(10, 10, 10)'
    : 'rgb(245, 245, 245)'

  const storage = createMemoryStorage()
  mmdRecord = {
    modelId: MODEL_ID,
    name: 'Hatsune Miku',
    authorName: 'Crypton Future Media',
    importedAt: 1766000000000,
    byteSize: 26400000,
    format: 'pmx',
    textureCount: 4,
    profiles: [
      { profileId: PROFILE_ID, name: 'Default' },
    ],
    morphs: [
      { name: 'smile_raw', slot: 'smile' },
      { name: 'anger_raw', slot: 'anger' },
      { name: 'blink_raw', slot: 'blinkRight' },
      { name: 'surprise_raw', slot: 'surprise' },
    ],
    resolvedSlots: ['smile', 'anger', 'blinkRight'],
    gazeBones: ['左目', '右目'],
    materials: ['Face', 'Hair', 'Dress'],
    motions: [],
  }
  const storedProfile: StoredMMDProfile = {
    profileId: PROFILE_ID,
    name: 'Default',
    body: {
      scale: 0.1,
    },
  }
  await storage.set(modelRecordKey(MODEL_ID), mmdRecord)
  await storage.set(modelProfileKey(MODEL_ID, PROFILE_ID), storedProfile)
  await storage.set(motionRecordKey(MODEL_ID, 'wave'), {
    motionId: 'wave',
    name: 'Wave',
    byteSize: 482000,
    createdAt: 1766000001000,
    durationMs: 3200,
  })

  services = createServices(storage)
  services.sharedValue.set(profileBodyLiveKey(MODEL_ID, PROFILE_ID), {
    scale: 0.115,
    offsetX: 0.05,
    offsetY: 0.03,
    rotationY: 12,
    expression: 'smile',
    materialOpacity: { Dress: 0.85 },
  })
  panelProps = {
    modelId: MODEL_ID,
    profileId: PROFILE_ID,
    surface: RendererMountSurfaceKind.PREVIEW,
    hostSurface: ModelDriverPanelHostSurface.SETTINGS,
    services,
  }
  mmdPreviewState.value = {
    readiness: RendererMountReadinessState.MODEL_LOADED,
    modelId: MODEL_ID,
    profileId: PROFILE_ID,
  }

  await import('virtual:uno.css')
  const sheetResponse = await fetch(`/@id/virtual:uno.css?direct&t=${Date.now()}`)
  expect(sheetResponse.ok, 'the dev server re-serves the compiled utility sheet').toBe(true)
  const sheetCss = await sheetResponse.text()
  expect(sheetCss, 'the regenerated sheet carries the shared panel primitive').toMatch(/\.rounded-2xl\s*\{/)
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(sheetCss)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]

  mountPanels()
  await vi.waitFor(() => expect(text()).toContain('unsaved changes'), { timeout: 15_000 })
  await document.fonts.ready

  const appearance = panelFor('Appearance')
  expect(appearance, 'the shipped MMD Appearance panel mounted').toBeTruthy()
  const style = getComputedStyle(appearance!)
  expect(style.borderRadius, 'SettingsPanel uses the shared rounded-2xl surface').toBe('16px')
  expect(style.backgroundColor, 'the panel surface paints a real background').not.toBe('rgba(0, 0, 0, 0)')
})

afterAll(() => {
  app?.unmount()
  rootElement?.remove()
  document.documentElement.style.colorScheme = ''
  document.body.style.margin = ''
  document.body.style.background = ''
})

describe('the polished MMD settings panels', () => {
  it('renders the real MMD panel stack with live profile and catalogue state', async () => {
    expect([
      ...(rootElement?.querySelectorAll('h2') ?? []),
    ].map(element => element.textContent?.trim())).toEqual([
      'Appearance',
      'Capabilities',
      'Motion',
    ])
    expect(text()).toContain('unsaved changes')
    expect(text()).toContain('Placement')
    expect(text()).toContain('Mount readiness: model-loaded')
    expect(text()).toContain('gaze bones found')
    expect(text()).toContain('smile')
    expect(text()).toContain('Wave (custom)')
    expect(text()).toContain('Imported VMDs (1)')
    expect(panelFor('Capabilities')).toBeTruthy()
    expect(panelFor('Motion')).toBeTruthy()

    await capturePanels(`model-driver-panels-mmd-${visualScheme}.png`)
  })

  it('filters the capability catalogue live and keeps the shared panel chrome intact', async () => {
    const capabilities = panelFor('Capabilities')!
    const search = capabilities.querySelector<HTMLInputElement>('input[placeholder^="Filter expressions, motions and materials"]')!
    expect(search, 'the catalogue filter is present').toBeTruthy()
    search.value = 'wave'
    search.dispatchEvent(new Event('input', { bubbles: true }))

    await vi.waitFor(() => expect(capabilities.textContent).not.toContain('Hair'))
    expect(capabilities.textContent).toContain('Wave (custom)')
    expect(capabilities.textContent).toContain('Nothing matches that filter.')
    expect(capabilities.textContent).not.toContain('anger')
    expect(getComputedStyle(capabilities).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-mmd-filtered-${visualScheme}.png`)
  })
})

describe('the remaining MMD settings panels', () => {
  it('renders the Rendering panel and persists a frame-cap choice', async () => {
    await services.storage.set(VIEW_SETTINGS_KEY, { ...DEFAULT_VIEW_SETTINGS, maxFps: 24 })
    mountPanels(MMDRenderPanel)
    await vi.waitFor(() => expect(text()).toContain('24 fps'), { timeout: 15_000 })

    const panel = panelFor('Rendering')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Auto-blink')
    expect(text()).toContain('Pointer tracking')
    expect(text()).toContain('Physics')
    expect(text()).toContain('Render scale')
    expect(text()).toContain('Camera field of view')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const sixty = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === '60')!
    expect(sixty, 'the frame-cap choices render').toBeTruthy()
    sixty.click()
    await vi.waitFor(async () => {
      expect((await services.storage.get<{ maxFps: number }>(VIEW_SETTINGS_KEY))?.maxFps).toBe(60)
    })
    await vi.waitFor(() => expect(text()).toContain('60 fps'))

    await capturePanels(`model-driver-panels-mmd-render-${visualScheme}.png`)
  })

  it('renders the Prompt editor and saves an authored change', async () => {
    const custom = await listMotionRecords(services.storage, MODEL_ID)
    const generated = await publishMMDPrompt({
      services,
      record: mmdRecord,
      profileId: PROFILE_ID,
      custom,
    })
    const seeded = await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID)
    expect(seeded?.version, 'the prompt was seeded before the panel mounted').toBe(generated.version)

    mountPanels(MMDPromptPanel)
    await vi.waitFor(() => expect(text()).toContain(`Version ${generated.version}`), { timeout: 15_000 })

    const panel = panelFor('Prompt')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Prompt text')
    expect(text()).toContain('Catalogue')
    expect(text()).toContain('Will publish')
    expect(text()).toContain('smile')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const editor = panel.querySelector<HTMLTextAreaElement>('textarea')!
    expect(editor.value).toBe(generated.text)
    editor.value = `${generated.text}\nA radiant smile. <|ACT:emotion="smile"|>`
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(panel.textContent).toContain('unpublished changes'))

    const save = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.includes('Save & publish'))!
    expect(save.disabled).toBe(false)
    save.click()
    await vi.waitFor(async () => {
      expect((await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID))?.version).toBe(generated.version + 1)
    })
    expect(panel.textContent).toContain(`saved and published v${generated.version + 1}`)
    expect((await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID))?.text).toContain('A radiant smile.')

    await capturePanels(`model-driver-panels-mmd-prompt-${visualScheme}.png`)
  })

  it('renders the Studio catalogues and commits an annotation change', async () => {
    mountPanels(MMDStudioPanel)
    await vi.waitFor(() => expect(text()).toContain('Expressions (3)'), { timeout: 15_000 })

    const panel = panelFor('Studio')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Motions (1)')
    expect(text()).toContain('Cycle expressions')
    expect(text()).toContain('smile')
    expect(text()).toContain('Wave')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const name = panel.querySelector<HTMLInputElement>('input[aria-label="Display name"]')!
    expect(name.value).toBe('')
    name.value = 'Radiant'
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(async () => {
      expect((await readModelRecord(services.storage, MODEL_ID))?.slotNotes?.smile?.label).toBe('Radiant')
    })
    expect(panel.textContent).toContain('saved')

    await capturePanels(`model-driver-panels-mmd-studio-${visualScheme}.png`)
  })

  it('applies an Appearance slider edit and saves the live draft to the profile', async () => {
    mountPanels(MMDAppearancePanel)
    await vi.waitFor(() => expect(text()).toContain('unsaved changes'), { timeout: 15_000 })

    const panel = panelFor('Appearance')!
    const slider = panel.querySelector<HTMLInputElement>('input[type="range"]')!
    slider.value = '2000'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(text()).toContain('0.20'))

    const save = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'Save profile')!
    save.click()
    await vi.waitFor(async () => {
      expect((await readProfile(services.storage, MODEL_ID, PROFILE_ID))?.body.scale).toBe(0.2)
    })
    await vi.waitFor(() => expect(text()).not.toContain('unsaved changes'))
    expect(text()).toContain('saved')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-mmd-appearance-saved-${visualScheme}.png`)
  })

  it('removes an imported VMD through the Motion panel and updates the stored catalogue', async () => {
    mountPanels(MMDMotionPanel)
    await vi.waitFor(() => expect(text()).toContain('Imported VMDs (1)'), { timeout: 15_000 })

    const panel = panelFor('Motion')!
    const remove = panel.querySelector<HTMLButtonElement>('button[aria-label^="Remove Wave"]')!
    expect(remove, 'the custom VMD row exposes its Remove action').toBeTruthy()
    remove.click()
    await vi.waitFor(async () => {
      expect(await listMotionRecords(services.storage, MODEL_ID)).toEqual([])
    })
    await vi.waitFor(() => expect(panel.textContent).toContain('Imported VMDs (0)'))
    expect(panel.textContent).not.toContain('470.7 KB')

    await capturePanels(`model-driver-panels-mmd-motion-removed-${visualScheme}.png`)
  })
})
