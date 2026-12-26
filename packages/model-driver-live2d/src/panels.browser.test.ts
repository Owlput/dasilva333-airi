/**
 * The Live2D settings panels, rendered for real in Chromium.
 *
 * The driver's shipped Appearance, Capabilities and Motion Vue components mount against the
 * contract's `HostServices` (in-memory storage and live values), the driver's own locale
 * records and the shared `@proj-airi/ui` primitives. No app shell, Pinia store or Electron
 * window rides along, so a broken panel style or missing primitive fails the computed-style
 * gate before the screenshots are written.
 *
 * Screenshots are review evidence, not golden-image diffs. They land in the package's ignored
 * `src/artifacts/`. The lane renders dark by default; set `VITE_LIVE2D_COLOR_SCHEME=light` to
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

import type { Live2DInspectableRenderer } from './authoring/live'
import type { StoredLive2DModel, StoredLive2DProfile } from './storage'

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
import Live2DAppearancePanel from './panels/Live2DAppearancePanel.vue'
import Live2DCapabilitiesPanel from './panels/Live2DCapabilitiesPanel.vue'
import Live2DHackPanel from './panels/Live2DHackPanel.vue'
import Live2DMotionPanel from './panels/Live2DMotionPanel.vue'
import Live2DParametersPanel from './panels/Live2DParametersPanel.vue'
import Live2DPromptPanel from './panels/Live2DPromptPanel.vue'
import Live2DRenderPanel from './panels/Live2DRenderPanel.vue'
import Live2DStudioPanel from './panels/Live2DStudioPanel.vue'

import { registerLiveRenderer } from './authoring/live'
import { LIVE2D_DRIVER_ID } from './manifest'
import { modelMotionKey } from './motion'
import { live2dPreviewState } from './panels/preview-context'
import { publishLive2DPrompt, readStoredPrompt } from './prompt'
import { modelParametersKey, readModelParameters, VIEW_SETTINGS_KEY } from './settings'
import { modelProfileKey, modelRecordKey, profileBodyLiveKey, readModelRecord, readProfile } from './storage'

import '@fontsource-variable/dm-sans/index.css'
import '@unocss/reset/tailwind.css'

const MODEL_ID = 'hiyori-casual'
const PROFILE_ID = 'default'
const visualScheme = import.meta.env.VITE_LIVE2D_COLOR_SCHEME === 'light'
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
    modelDriverId: LIVE2D_DRIVER_ID,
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
          message: 'The Live2D panel lane has no mount attached',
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
let live2dRecord: StoredLive2DModel

const BASE_PANELS: Component[] = [
  Live2DAppearancePanel,
  Live2DCapabilitiesPanel,
  Live2DMotionPanel,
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
  live2dRecord = {
    modelId: MODEL_ID,
    name: 'Hiyori',
    authorName: 'Live2D Inc.',
    importedAt: 1766000000000,
    byteSize: 18400000,
    settingsFile: 'Hiyori.model3.json',
    profiles: [
      { profileId: PROFILE_ID, name: 'Default' },
    ],
    expressions: [
      { key: 'happy', label: 'Happy' },
      { key: 'sad', label: 'Sad' },
      { key: 'surprised', label: 'Surprised' },
      { key: 'relaxed', label: 'Relaxed' },
    ],
    motions: [
      {
        key: 'Idle#0',
        group: 'Idle',
        index: 0,
        label: 'Idle breathing',
      },
      {
        key: 'Idle#1',
        group: 'Idle',
        index: 1,
        label: 'Idle wave',
      },
      {
        key: 'Tap#0',
        group: 'Tap',
        index: 0,
        label: 'Tap sparkle',
      },
    ],
    hitAreas: ['Head', 'Body'],
  }
  const storedProfile: StoredLive2DProfile = {
    profileId: PROFILE_ID,
    name: 'Default',
    body: {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      anchorY: 0.5,
      opacity: 1,
    },
  }
  await storage.set(modelRecordKey(MODEL_ID), live2dRecord)
  await storage.set(modelProfileKey(MODEL_ID, PROFILE_ID), storedProfile)

  services = createServices(storage)
  services.sharedValue.set(profileBodyLiveKey(MODEL_ID, PROFILE_ID), {
    scale: 1.15,
    offsetX: 18,
    offsetY: -24,
    anchorY: 0.56,
    opacity: 0.9,
    expression: 'happy',
  })
  services.sharedValue.set(modelMotionKey(MODEL_ID), {
    idle: 'rotate',
    idleKeys: ['Idle#0', 'Idle#1'],
    order: 'sequential',
    sound: true,
  })
  panelProps = {
    modelId: MODEL_ID,
    profileId: PROFILE_ID,
    surface: RendererMountSurfaceKind.PREVIEW,
    hostSurface: ModelDriverPanelHostSurface.SETTINGS,
    services,
  }
  live2dPreviewState.value = {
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
  expect(appearance, 'the shipped Live2D Appearance panel mounted').toBeTruthy()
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

describe('the polished Live2D settings panels', () => {
  it('renders the real Live2D panel stack with live profile state and writes the visual artifact', async () => {
    expect([
      ...(rootElement?.querySelectorAll('h2') ?? []),
    ].map(element => element.textContent?.trim())).toEqual([
      'Appearance',
      'Capabilities',
      'Motion',
    ])
    expect(text()).toContain('unsaved changes')
    expect(text()).toContain('Placement')
    expect(text()).toContain('Readiness: model-loaded')
    expect(text()).toContain('Happy')
    expect(text()).toContain('Tap sparkle')
    expect(text()).toContain('When nothing is cued')
    expect(text()).toContain('Idle breathing')
    expect(panelFor('Capabilities')).toBeTruthy()
    expect(panelFor('Motion')).toBeTruthy()

    await capturePanels(`model-driver-panels-live2d-${visualScheme}.png`)
  })

  it('filters the capability catalogue live and keeps the shared panel chrome intact', async () => {
    const capabilities = panelFor('Capabilities')!
    const search = capabilities.querySelector<HTMLInputElement>('input[placeholder^="Filter expressions, motions and touch regions"]')!
    expect(search, 'the catalogue filter is present').toBeTruthy()
    search.value = 'sparkle'
    search.dispatchEvent(new Event('input', { bubbles: true }))

    await vi.waitFor(() => expect(capabilities.textContent).not.toContain('Happy'))
    expect(capabilities.textContent).toContain('Tap sparkle')
    expect(capabilities.textContent).toContain('Nothing matches that filter.')
    expect(capabilities.textContent).not.toContain('Idle breathing')
    expect(getComputedStyle(capabilities).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-live2d-filtered-${visualScheme}.png`)
  })
})

describe('the remaining Live2D settings panels', () => {
  it('renders the Parameters panel and removes a pinned custom parameter', async () => {
    await services.storage.set(modelParametersKey(MODEL_ID), {
      ParamAngleX: 12,
      ParamBreath: 0.4,
    })
    mountPanels(Live2DParametersPanel)
    await vi.waitFor(() => expect(text()).toContain('ParamBreath'), { timeout: 15_000 })

    const panel = panelFor('Parameters')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Quick controls')
    expect(text()).toContain('Head turn (left / right)')
    expect(text()).toContain('Other parameters')
    expect(text()).toContain('Head turn (left / right)12')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const clear = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'Clear' && button.parentElement?.textContent?.includes('ParamBreath'))!
    expect(clear, 'the pinned custom parameter has a Clear button').toBeTruthy()
    clear.click()
    await vi.waitFor(async () => {
      expect((await readModelParameters(services, MODEL_ID)).ParamBreath).toBeUndefined()
    })
    await vi.waitFor(() => expect(text()).not.toContain('ParamBreath'))

    await capturePanels(`model-driver-panels-live2d-parameters-${visualScheme}.png`)
  })

  it('renders the Rendering panel and persists a frame-cap choice', async () => {
    await services.storage.set(VIEW_SETTINGS_KEY, {
      maxFps: 24,
      shadow: true,
      autoBlink: true,
      mouseTracking: true,
      followSpeed: 0.5,
      eyeOffset: { x: 0, y: 0 },
    })
    mountPanels(Live2DRenderPanel)
    await vi.waitFor(() => expect(text()).toContain('24 fps'), { timeout: 15_000 })

    const panel = panelFor('Rendering')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Drop shadow')
    expect(text()).toContain('Follow the pointer')
    expect(text()).toContain('Follow speed')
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

    await capturePanels(`model-driver-panels-live2d-render-${visualScheme}.png`)
  })

  it('renders the Prompt editor and saves an authored change', async () => {
    const generated = await publishLive2DPrompt({
      services,
      record: live2dRecord,
      profileId: PROFILE_ID,
    })
    const seeded = await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID)
    expect(seeded?.version, 'the prompt was seeded before the panel mounted').toBe(generated.version)

    mountPanels(Live2DPromptPanel)
    await vi.waitFor(() => expect(text()).toContain(`v${generated.version}`), { timeout: 15_000 })

    const panel = panelFor('Prompt')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Prompt text')
    expect(text()).toContain('Catalogue')
    expect(text()).toContain('What will be published')
    expect(text()).toContain('Happy')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const editor = panel.querySelector<HTMLTextAreaElement>('textarea')!
    expect(editor.value).toBe(generated.text)
    editor.value = `${generated.text}\nA radiant smile. <|ACT:emotion="happy"|>`
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(panel.textContent).toContain('unsaved changes'))

    const save = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.includes('Save & publish'))!
    expect(save.disabled).toBe(false)
    save.click()
    await vi.waitFor(async () => {
      expect((await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID))?.version).toBe(generated.version + 1)
    })
    expect(panel.textContent).toContain(`Published version ${generated.version + 1}`)
    expect((await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID))?.text).toContain('A radiant smile.')

    await capturePanels(`model-driver-panels-live2d-prompt-${visualScheme}.png`)
  })

  it('renders the Studio catalogues and commits an annotation change', async () => {
    mountPanels(Live2DStudioPanel)
    await vi.waitFor(() => expect(text()).toContain('Expressions (4)'), { timeout: 15_000 })

    const panel = panelFor('Studio')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Motions (3)')
    expect(text()).toContain('Idle#0')
    expect(text()).toContain('Tap#0')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const name = panel.querySelector<HTMLInputElement>('input[aria-label="Human name"]')!
    expect(name.value).toBe('Happy')
    name.value = 'Radiant'
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(async () => {
      expect((await readModelRecord(services.storage, MODEL_ID))?.expressions[0]?.label).toBe('Radiant')
    })
    expect(panel.textContent).toContain('Saved')

    await capturePanels(`model-driver-panels-live2d-studio-${visualScheme}.png`)
  })

  it('renders the L-HACK panel and its honest no-renderer state', async () => {
    mountPanels(Live2DHackPanel)
    await vi.waitFor(() => expect(text()).toContain('L-HACK'), { timeout: 15_000 })

    const panel = panelFor('L-HACK')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('An advanced live inspector')
    expect(text()).toContain('there is no live model to inspect')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-live2d-lhack-${visualScheme}.png`)
  })

  it('renders L-HACK tabs and drawables from a registered live renderer', async () => {
    mountPanels(Live2DHackPanel)
    await vi.waitFor(() => expect(text()).toContain('L-HACK'), { timeout: 15_000 })

    const liveRenderer: Live2DInspectableRenderer = {
      state: () => ({
        readiness: RendererMountReadinessState.MODEL_LOADED,
        modelId: MODEL_ID,
        profileId: PROFILE_ID,
      }),
      load: async () => ({ ok: true }),
      applyExpression: async () => true,
      applySpeechMouth: () => {},
      playMotion: async () => true,
      applyProfile: async () => 'applied',
      setGaze: () => true,
      setCaption: () => {},
      reset: async () => true,
      capture: async () => null,
      occupiesPoint: () => false,
      hitTest: () => null,
      stopAll: () => {},
      setVisible: () => {},
      setPaused: () => {},
      applyPointer: () => {},
      setPointerAt: () => {},
      dispose: () => {},
      onChange: () => () => {},
      atlases: () => [
        { index: 0, drawables: 1 },
      ],
      replaceAtlas: async () => false,
      drawables: () => [
        {
          id: 'Drawable_Hair',
          index: 0,
          hidden: false,
          atlas: 0,
          uv: { x: 0, y: 0, width: 0.5, height: 0.5 },
          part: 0,
          renderOrder: 2,
          drawOrder: 1,
          masks: 0,
          invertedMask: false,
          blend: 'normal',
        },
      ],
      setDrawableHidden: () => true,
      parts: () => [
        {
          id: 'PartHead',
          index: 0,
          drawables: 1,
          hiddenDrawables: 0,
        },
      ],
      setPartHidden: () => true,
      parameters: () => [
        {
          id: 'ParamAngleX',
          index: 0,
          min: -30,
          max: 30,
          default: 0,
          value: 12,
        },
      ],
    }
    const withdraw = registerLiveRenderer(RendererMountSurfaceKind.PREVIEW, liveRenderer)
    try {
      const panel = panelFor('L-HACK')!
      await vi.waitFor(() => expect(text()).toContain('PartHead'), { timeout: 15_000 })
      expect(text()).toContain('Drawables')
      expect(text()).toContain('Atlases')
      expect(text()).toContain('Forge')
      expect(text()).toContain('Blueprint')

      const part = [
        ...panel.querySelectorAll<HTMLButtonElement>('button'),
      ].find(button => button.textContent?.includes('PartHead'))!
      part.click()
      await vi.waitFor(() => expect(text()).toContain('Drawable_Hair'))

      const parametersTab = [
        ...panel.querySelectorAll<HTMLButtonElement>('button'),
      ].find(button => button.textContent?.trim() === 'Parameters')!
      parametersTab.click()
      await vi.waitFor(() => expect(text()).toContain('ParamAngleX'))
      expect(text()).toContain('1 pinned')
    }
    finally {
      withdraw()
    }

    await capturePanels(`model-driver-panels-live2d-lhack-live-${visualScheme}.png`)
  })

  it('applies an Appearance slider edit and saves the live draft to the profile', async () => {
    mountPanels(Live2DAppearancePanel)
    await vi.waitFor(() => expect(text()).toContain('unsaved changes'), { timeout: 15_000 })

    const panel = panelFor('Appearance')!
    const slider = panel.querySelector<HTMLInputElement>('input[type="range"]')!
    slider.value = '12500'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(text()).toContain('1.25'))

    const save = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'Save profile')!
    save.click()
    await vi.waitFor(async () => {
      expect((await readProfile(services.storage, MODEL_ID, PROFILE_ID))?.body.scale).toBe(1.25)
    })
    await vi.waitFor(() => expect(text()).not.toContain('unsaved changes'))
    expect(text()).toContain('saved')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-live2d-appearance-saved-${visualScheme}.png`)
  })

  it('applies the idle mode chosen in Motion to the model policy record', async () => {
    mountPanels(Live2DMotionPanel)
    await vi.waitFor(() => expect(text()).toContain('2 motion(s) in this rotation'), { timeout: 15_000 })

    const panel = panelFor('Motion')!
    const hold = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'Hold still')!
    expect(hold).toBeTruthy()
    hold.click()
    await vi.waitFor(async () => {
      expect((await services.storage.get<{ idle: string }>(modelMotionKey(MODEL_ID)))?.idle).toBe('hold')
    })
    expect(panel.textContent).toContain('Play nothing on the driver\'s own.')

    await capturePanels(`model-driver-panels-live2d-motion-hold-${visualScheme}.png`)
  })
})
