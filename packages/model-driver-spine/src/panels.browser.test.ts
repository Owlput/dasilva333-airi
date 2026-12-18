/**
 * The Spine settings panels, rendered for real in Chromium.
 *
 * The driver's shipped Appearance, Capabilities and Motion Vue components mount against the
 * contract's `HostServices` (in-memory storage and live values), the driver's own locale
 * records and the shared `@proj-airi/ui` primitives. No app shell, Pinia store or Electron
 * window rides along, so a broken panel style or missing primitive fails the computed-style
 * gate before the screenshots are written.
 *
 * Screenshots are review evidence, not golden-image diffs. They land in the package's ignored
 * `src/artifacts/`. The lane renders dark by default; set `VITE_SPINE_COLOR_SCHEME=light` to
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

import type { StoredSpine, StoredSpineProfile } from './storage'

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
import SpineAppearancePanel from './panels/SpineAppearancePanel.vue'
import SpineCapabilitiesPanel from './panels/SpineCapabilitiesPanel.vue'
import SpineMotionPanel from './panels/SpineMotionPanel.vue'
import SpinePromptPanel from './panels/SpinePromptPanel.vue'
import SpineRenderPanel from './panels/SpineRenderPanel.vue'
import SpineStudioPanel from './panels/SpineStudioPanel.vue'

import { SPINE_DRIVER_ID } from './manifest'
import { publishSpinePrompt, readStoredPrompt } from './prompt'
import { VIEW_SETTINGS_KEY } from './settings'
import { modelProfileKey, modelRecordKey, profileBodyLiveKey, readModelRecord, readProfile } from './storage'

import '@fontsource-variable/dm-sans/index.css'
import '@unocss/reset/tailwind.css'

const MODEL_ID = 'raiden-default'
const PROFILE_ID = 'default'
const visualScheme = import.meta.env.VITE_SPINE_COLOR_SCHEME === 'light'
  ? 'light'
  : 'dark'

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  messages: { en: driverLocales.en as unknown as LocaleMessages<object> },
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
    modelDriverId: SPINE_DRIVER_ID,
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
          message: 'The Spine panel lane has no mount attached',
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
let spineRecord: StoredSpine

const BASE_PANELS: Component[] = [
  SpineAppearancePanel,
  SpineCapabilitiesPanel,
  SpineMotionPanel,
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
  const layout = {
    skeletonPath: 'adventurer/skeleton.json',
    skeletonFormat: 'json' as const,
    atlasPath: 'adventurer/skeleton.atlas',
    texturePaths: ['adventurer/texture.png'],
  }
  spineRecord = {
    modelId: MODEL_ID,
    name: 'Raiden',
    authorName: 'Spine Studio',
    importedAt: 1766000000000,
    byteSize: 9400000,
    spineVersion: '4.2',
    profiles: [
      { profileId: PROFILE_ID, name: 'Default' },
    ],
    variants: [
      { name: 'adventurer', layout, premultipliedAlpha: false },
      {
        name: 'cloak',
        layout: {
          ...layout,
          skeletonPath: 'cloak/skeleton.json',
          atlasPath: 'cloak/skeleton.atlas',
          texturePaths: ['cloak/texture.png'],
        },
        premultipliedAlpha: true,
      },
    ],
    animations: [
      { name: 'idle', durationMs: 2400 },
      { name: 'stand', durationMs: 1600 },
      { name: 'wave', durationMs: 1200 },
    ],
    skins: ['default', 'armored'],
    resolvedEmotions: ['happy', 'angry', 'neutral'],
    model0: {
      scaleFactor: 1.1,
      motionKeys: ['idle', 'wave'],
      hitAreaNames: ['head'],
      unused: [],
    },
  }
  const storedProfile: StoredSpineProfile = {
    profileId: PROFILE_ID,
    name: 'Default',
    body: {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      animationSpeed: 1,
      variant: 'adventurer',
      skin: 'default',
      idle: 'idle',
      idleAnimations: ['idle'],
    },
  }
  await storage.set(modelRecordKey(MODEL_ID), spineRecord)
  await storage.set(modelProfileKey(MODEL_ID, PROFILE_ID), storedProfile)

  services = createServices(storage)
  services.sharedValue.set(profileBodyLiveKey(MODEL_ID, PROFILE_ID), {
    scale: 1.08,
    offsetX: 24,
    offsetY: -18,
    animationSpeed: 1.15,
    variant: 'adventurer',
    skin: 'armored',
    idle: 'idle',
    idleAnimations: ['idle', 'wave'],
  })
  panelProps = {
    modelId: MODEL_ID,
    profileId: PROFILE_ID,
    readiness: RendererMountReadinessState.MODEL_LOADED,
    surface: RendererMountSurfaceKind.PREVIEW,
    hostSurface: ModelDriverPanelHostSurface.SETTINGS,
    services,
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
  expect(appearance, 'the shipped Spine Appearance panel mounted').toBeTruthy()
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

describe('the polished Spine settings panels', () => {
  it('renders the real Spine panel stack with live profile and catalogue state', async () => {
    expect([
      ...(rootElement?.querySelectorAll('h2') ?? []),
    ].map(element => element.textContent?.trim())).toEqual([
      'Appearance',
      'Capabilities',
      'Motion',
    ])
    expect(text()).toContain('unsaved changes')
    expect(text()).toContain('Placement')
    expect(text()).toContain('Variant & skin')
    expect(text()).toContain('Spine version 4.2')
    expect(text()).toContain('adventurer')
    expect(text()).toContain('armored')
    expect(text()).toContain('Idle animation')
    expect(text()).toContain('Idle cycle')
    expect(panelFor('Capabilities')).toBeTruthy()
    expect(panelFor('Motion')).toBeTruthy()

    await capturePanels(`model-driver-panels-spine-${visualScheme}.png`)
  })

  it('updates the idle cycle in the real Motion panel and keeps the shared panel chrome intact', async () => {
    const motion = panelFor('Motion')!
    const wave = [
      ...motion.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.toLowerCase().includes('wave'))!
    expect(wave, 'the catalogue renders a Wave cycle button').toBeTruthy()
    expect(wave.getAttribute('aria-pressed')).toBe('true')

    wave.click()
    await vi.waitFor(() => expect(wave.getAttribute('aria-pressed')).toBe('false'))
    expect(motion.textContent).toContain('Pick one more animation to turn this into a cycle.')
    expect(motion.textContent).toContain('unsaved changes')
    expect(getComputedStyle(motion).borderRadius).toBe('16px')

    const save = [
      ...motion.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'Save profile')!
    save.click()
    await vi.waitFor(async () => {
      expect((await readProfile(services.storage, MODEL_ID, PROFILE_ID))?.body.idleAnimations).toEqual(['idle'])
    })
    await vi.waitFor(() => expect(motion.textContent).not.toContain('unsaved changes'))
    expect(motion.textContent).toContain('saved')

    await capturePanels(`model-driver-panels-spine-cycle-${visualScheme}.png`)
  })
})

describe('the remaining Spine settings panels', () => {
  it('renders the Rendering panel and persists a frame-cap choice', async () => {
    await services.storage.set(VIEW_SETTINGS_KEY, { maxFps: 24, renderScale: 1, mixDuration: 0.2 })
    mountPanels(SpineRenderPanel)
    await vi.waitFor(() => expect(text()).toContain('24 fps'), { timeout: 15_000 })

    const panel = panelFor('Rendering')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Frame cap')
    expect(text()).toContain('Render scale')
    expect(text()).toContain('Cross-fade')
    expect(text()).toContain('Save settings')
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

    await capturePanels(`model-driver-panels-spine-render-${visualScheme}.png`)
  })

  it('renders the Prompt editor and saves an authored change', async () => {
    const generated = await publishSpinePrompt({
      services,
      record: spineRecord,
      profileId: PROFILE_ID,
    })
    const seeded = await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID)
    expect(seeded?.version, 'the prompt was seeded before the panel mounted').toBe(generated.version)

    mountPanels(SpinePromptPanel)
    await vi.waitFor(() => expect(text()).toContain(`v${generated.version}`), { timeout: 15_000 })

    const panel = panelFor('Prompt')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Prompt text')
    expect(text()).toContain('Catalogue')
    expect(text()).toContain('Tokens this text will publish')
    expect(text()).toContain('happy')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const editor = panel.querySelector<HTMLTextAreaElement>('textarea')!
    expect(editor.value).toBe(generated.text)
    editor.value = `${generated.text}\nA radiant smile. <|ACT:emotion="happy"|>`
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

    await capturePanels(`model-driver-panels-spine-prompt-${visualScheme}.png`)
  })

  it('renders the Studio catalogues and commits an annotation change', async () => {
    mountPanels(SpineStudioPanel)
    await vi.waitFor(() => expect(text()).toContain('Emotions (3)'), { timeout: 15_000 })

    const panel = panelFor('Studio')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Animations (3)')
    expect(text()).toContain('Cycle emotions')
    expect(text()).toContain('happy')
    expect(text()).toContain('idle')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const name = panel.querySelector<HTMLInputElement>('input[aria-label="Display name"]')!
    expect(name.value).toBe('')
    name.value = 'Radiant'
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(async () => {
      expect((await readModelRecord(services.storage, MODEL_ID))?.emotionNotes?.happy?.label).toBe('Radiant')
    })
    expect(panel.textContent).toContain('saved')

    await capturePanels(`model-driver-panels-spine-studio-${visualScheme}.png`)
  })

  it('applies an Appearance slider edit and saves the live draft to the profile', async () => {
    services.sharedValue.set(profileBodyLiveKey(MODEL_ID, PROFILE_ID), {
      scale: 1.08,
      offsetX: -32,
      offsetY: -18,
      animationSpeed: 1.15,
      variant: 'adventurer',
      skin: 'armored',
      idle: 'idle',
      idleAnimations: ['idle'],
    })
    mountPanels(SpineAppearancePanel)
    await vi.waitFor(() => expect(text()).toContain('unsaved changes'), { timeout: 15_000 })

    const panel = panelFor('Appearance')!
    const slider = panel.querySelector<HTMLInputElement>('input[type="range"]')!
    slider.value = '500000'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(text()).toContain('50px'))

    const save = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'Save profile')!
    save.click()
    await vi.waitFor(async () => {
      expect((await readProfile(services.storage, MODEL_ID, PROFILE_ID))?.body.offsetX).toBe(50)
    })
    await vi.waitFor(() => expect(text()).not.toContain('unsaved changes'))
    expect(text()).toContain('saved')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-spine-appearance-saved-${visualScheme}.png`)
  })
})
