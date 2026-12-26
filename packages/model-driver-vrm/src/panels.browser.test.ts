/**
 * The model-driver settings panels, rendered for real in Chromium.
 *
 * This is the visual lane for the panels' polished settings surface: the shipped VRM Appearance,
 * Capabilities and Motion Vue components mount against the contract's `HostServices` (in-memory
 * storage and live values), their own locale records, and the shared `@proj-airi/ui` primitives.
 * No app shell, Pinia store or Electron window rides along, so a broken panel style or missing
 * primitive fails the computed-style gate before the screenshots are written.
 *
 * The screenshots are evidence for review, not golden-image diffs: `page.screenshot` writes them
 * into this driver package's gitignored `src/artifacts/` directory. The lane renders dark by default
 * (the root UnoCSS config's `dark:` variants follow the browser color scheme, set to dark in
 * `vitest.browser.config.ts`). Run with `VITE_VRM_COLOR_SCHEME=light` to capture the light-mode
 * counterparts to differently suffixed artifact names.
 */

import type {
  HostLogger,
  HostServices,
  HostStorageInterface,
  ModelDriverPanelProps,
} from '@proj-airi/stage-renderer-sdk'
import type { App, Component } from 'vue'
import type { LocaleMessages } from 'vue-i18n'

import type { StoredVRM, StoredVRMA } from './storage'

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
import VRMAppearancePanel from './panels/VRMAppearancePanel.vue'
import VRMCapabilitiesPanel from './panels/VRMCapabilitiesPanel.vue'
import VRMMotionPanel from './panels/VRMMotionPanel.vue'
import VRMPromptPanel from './panels/VRMPromptPanel.vue'
import VRMRenderPanel from './panels/VRMRenderPanel.vue'
import VRMStudioPanel from './panels/VRMStudioPanel.vue'

import { VRM_DRIVER_ID } from './manifest'
import { vrmPreviewState } from './panels/preview-context'
import { publishVRMPrompt, readStoredPrompt } from './prompt'
import { MOTION_SETTINGS_KEY, VIEW_SETTINGS_KEY } from './settings'
import { modelProfileKey, modelRecordKey, readModelRecord, readProfile, vrmaRecordKey } from './storage'

// Build infrastructure: the same reset and font the apps ship, plus the driver's own copy.
// `virtual:uno.css` is loaded in `beforeAll` for the transform-order reason the picker lane documents.
import '@fontsource-variable/dm-sans/index.css'
import '@unocss/reset/tailwind.css'

const MODEL_ID = 'aoi-casual'
const PROFILE_ID = 'default'
const visualScheme = import.meta.env.VITE_VRM_COLOR_SCHEME === 'light'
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
          message: 'The VRM panel screenshot lane has no mount attached',
        },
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
let vrmRecord: StoredVRM
let vrmCustom: StoredVRMA[]

const BASE_PANELS: Component[] = [
  VRMAppearancePanel,
  VRMCapabilitiesPanel,
  VRMMotionPanel,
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
  // Element screenshots paint only the visible viewport; grow it to the full stack before the shot
  // so a tall panel is never cropped while the saved image still ends with the last panel.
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
  vrmRecord = {
    modelId: MODEL_ID,
    name: 'Aoi -?Casual',
    authorName: 'AIRI Studio',
    importedAt: 1766000000000,
    byteSize: 14800000,
    profiles: [
      { profileId: PROFILE_ID, name: 'Default' },
    ],
    expressions: [
      { key: 'happy', label: 'Happy' },
      { key: 'sad', label: 'Sad' },
      { key: 'angry', label: 'Angry' },
      { key: 'surprised', label: 'Surprised' },
      { key: 'relaxed', label: 'Relaxed' },
      { key: 'blink', label: 'Blink' },
    ],
    animations: [
      {
        key: 'clip#0',
        label: 'Idle breathing',
        source: 'clip',
        clipIndex: 0,
        durationMs: 3200,
      },
      {
        key: 'clip#1',
        label: 'Wave hello',
        source: 'clip',
        clipIndex: 1,
        durationMs: 2100,
      },
      {
        key: 'clip#2',
        label: 'Little stretch',
        source: 'clip',
        clipIndex: 2,
        durationMs: 4200,
      },
    ],
    meshes: [
      'Body',
      'Hair',
      'Jacket',
      'Glasses',
      'Hair ribbon',
    ],
  }
  await storage.set(modelRecordKey(MODEL_ID), vrmRecord)
  await storage.set(modelProfileKey(MODEL_ID, PROFILE_ID), {
    profileId: PROFILE_ID,
    name: 'Default',
    body: {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      rotationY: 0,
    },
  })
  vrmCustom = [
    {
      vrmaId: 'wave-bright',
      name: 'Wave bright',
      byteSize: 482000,
      createdAt: 1766000001000,
      durationMs: 2400,
    },
    {
      vrmaId: 'sleepy-stretch',
      name: 'Sleepy stretch',
      byteSize: 614000,
      createdAt: 1766000002000,
      durationMs: 4100,
    },
  ]
  for (const record of vrmCustom) {
    await storage.set(vrmaRecordKey(MODEL_ID, record.vrmaId), record)
  }

  services = createServices(storage)
  // A live draft is ahead of the stored profile, so the Appearance panel shows its honest unsaved state.
  services.sharedValue.set(`${modelProfileKey(MODEL_ID, PROFILE_ID)}.body`, {
    scale: 1.15,
    offsetX: 0.04,
    offsetY: -0.06,
    rotationY: 12,
    expression: 'happy',
    meshVisibility: { Glasses: false },
  })
  panelProps = {
    modelId: MODEL_ID,
    profileId: PROFILE_ID,
    surface: RendererMountSurfaceKind.PREVIEW,
    hostSurface: ModelDriverPanelHostSurface.SETTINGS,
    services,
  }
  vrmPreviewState.value = {
    readiness: RendererMountReadinessState.MODEL_LOADED,
    modelId: MODEL_ID,
    profileId: PROFILE_ID,
  }

  // Every static import above is transformed by now; fetch the raw sheet through a cache-busting
  // URL so the current Uno context includes the panels' utilities, then adopt it. Same gate as
  // the picker lane: a styled screenshot must fail loudly rather than photograph a bare tree.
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
  expect(appearance, 'the shipped VRM Appearance panel mounted').toBeTruthy()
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

describe('the polished model-driver settings panels', () => {
  it('renders the real VRM panel stack with live profile state and writes the visual artifact', async () => {
    expect([
      ...(rootElement?.querySelectorAll('h2') ?? []),
    ].map(element => element.textContent?.trim())).toEqual([
      'Appearance',
      'Capabilities',
      'Motion',
    ])
    expect(text()).toContain('unsaved changes')
    expect(text()).toContain('Framing')
    expect(text()).toContain('Mount readiness: model-loaded')
    expect(text()).toContain('Procedural')
    expect(text()).toContain('FlowMDM')
    expect(panelFor('Capabilities')).toBeTruthy()
    expect(panelFor('Motion')).toBeTruthy()

    await capturePanels(`model-driver-panels-vrm-${visualScheme}.png`)
  })

  it('filters the capability catalogue live and keeps the shared panel chrome intact', async () => {
    const capabilities = panelFor('Capabilities')!
    const search = capabilities.querySelector<HTMLInputElement>('input[placeholder^="Filter expressions"]')!
    expect(search, 'the catalogue filter is present').toBeTruthy()
    search.value = 'wave'
    search.dispatchEvent(new Event('input', { bubbles: true }))

    await vi.waitFor(() => expect(capabilities.textContent).not.toContain('Happy'))
    expect(capabilities.textContent).toContain('Wave hello')
    expect(capabilities.textContent).toContain('Wave bright (custom)')
    expect(capabilities.textContent).toContain('Nothing matches that filter.')
    expect(capabilities.textContent).not.toContain('Idle breathing')
    expect(getComputedStyle(capabilities).borderRadius).toBe('16px')

    await capturePanels(`model-driver-panels-vrm-filtered-${visualScheme}.png`)
  })
})

describe('the remaining VRM settings panels', () => {
  it('renders the Rendering panel and persists a frame-cap choice', async () => {
    await services.storage.set(VIEW_SETTINGS_KEY, { maxFps: 24, autoBlink: true, mouseTracking: true })
    mountPanels(VRMRenderPanel)
    await vi.waitFor(() => expect(text()).toContain('24 fps'), { timeout: 15_000 })

    const panel = panelFor('Rendering')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Frame cap')
    expect(text()).toContain('Follow the pointer')
    expect(text()).toContain('Unlimited')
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

    await capturePanels(`model-driver-panels-vrm-render-${visualScheme}.png`)
  })

  it('renders the Prompt editor with a stored prompt and saves an authored change', async () => {
    const generated = await publishVRMPrompt({
      services,
      record: vrmRecord,
      profileId: PROFILE_ID,
      custom: vrmCustom,
    })
    const seeded = await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID)
    expect(seeded?.version, 'the prompt was seeded before the panel mounted').toBe(generated.version)
    expect(seeded?.text, 'the stored prompt carries generated text').toContain('Happy')
    mountPanels(VRMPromptPanel)
    await vi.waitFor(() => expect(text()).toContain(`v${generated.version}`), { timeout: 15_000 })

    const panel = panelFor('Prompt')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Prompt text')
    expect(text()).toContain('Tokens this model has')
    expect(text()).toContain('This is what would publish')
    expect(text()).toContain('Happy')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const editor = panel.querySelector<HTMLTextAreaElement>('textarea')!
    expect(editor.value).toBe(generated.text)
    editor.value = `${generated.text}\nA radiant smile. <|ACT:emotion="happy"|>`
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(panel.textContent).toContain('draft differs from published'))

    const save = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.includes('Save & publish'))!
    expect(save.disabled).toBe(false)
    save.click()
    await vi.waitFor(async () => {
      expect((await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID))?.version).toBe(generated.version + 1)
    })
    expect(panel.textContent).toContain(`published v${generated.version + 1}`)
    expect((await readStoredPrompt(services.storage, MODEL_ID, PROFILE_ID))?.text).toContain('A radiant smile.')

    await capturePanels(`model-driver-panels-vrm-prompt-${visualScheme}.png`)
  })

  it('renders the Studio catalogues and commits an annotation change', async () => {
    mountPanels(VRMStudioPanel)
    await vi.waitFor(() => expect(text()).toContain('Expressions (6)'), { timeout: 15_000 })

    const panel = panelFor('Studio')!
    expect(panel).toBeTruthy()
    expect(text()).toContain('Animations (3)')
    expect(text()).toContain('Custom VRMAs (2)')
    expect(text()).toContain('Wave bright')
    expect(text()).toContain('Cycle faces')
    expect(getComputedStyle(panel).borderRadius).toBe('16px')

    const name = panel.querySelector<HTMLInputElement>('input[aria-label="Human name"]')!
    expect(name.value).toBe('Happy')
    name.value = 'Radiant'
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(async () => {
      expect((await readModelRecord(services.storage, MODEL_ID))?.expressions[0]?.label).toBe('Radiant')
    })
    expect(panel.textContent).toContain('Saved')

    await capturePanels(`model-driver-panels-vrm-studio-${visualScheme}.png`)
  })

  it('applies an Appearance slider edit and saves the live draft to the profile', async () => {
    mountPanels(VRMAppearancePanel)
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

    await capturePanels(`model-driver-panels-vrm-appearance-saved-${visualScheme}.png`)
  })

  it('applies the selected motion engine to driver storage', async () => {
    mountPanels(VRMMotionPanel)
    await vi.waitFor(() => expect(text()).toContain('Motion engine'), { timeout: 15_000 })

    const panel = panelFor('Motion')!
    const flowmdm = [
      ...panel.querySelectorAll<HTMLButtonElement>('button'),
    ].find(button => button.textContent?.trim() === 'FlowMDM')!
    expect(flowmdm).toBeTruthy()
    flowmdm.click()
    await vi.waitFor(async () => {
      expect((await services.storage.get<{ engine: string }>(MOTION_SETTINGS_KEY))?.engine).toBe('flowmdm')
    })
    expect(panel.textContent).toContain('FlowMDM')

    await capturePanels(`model-driver-panels-vrm-motion-engine-${visualScheme}.png`)
  })
})
