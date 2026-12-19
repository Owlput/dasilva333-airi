/**
 * The Spine driver's render golden: catalog → import → mount → real pixels, in Chromium.
 *
 * Other Spine suites prove the bytes and the panels; this one answers the question none of them can: does the
 * downloaded samples actually draw through the driver's own chain, with no host in the loop? The shipped
 * `SpineMount.vue` is mounted against the driver's `spineSession`; a `LOAD` cue goes through the same
 * `applyCueEnvelope` the provider entry uses, and the WebGL canvas is read back for opaque, coloured pixels
 * before a Playwright screenshot is saved as review evidence.
 *
 * The samples are staged once by `scripts/prepare-render-assets.ts` (`pnpm -F @proj-airi/model-driver-spine
 * assets`) through the same catalog `downloadModel` the picker calls, then cached in the gitignored
 * `.fixtures/` directory and served to the browser by Vite. The test itself never downloads.
 */
import type {
  HostLogger,
  HostServices,
  HostStorageInterface,
  RendererMountReadinessState,
} from '@proj-airi/stage-renderer-sdk'
import type { App } from 'vue'
import type { LocaleMessages } from 'vue-i18n'

import {
  ContractFailureCode,
  CueKind,
  CueSource,
  HostWindowKind,
  MODEL_DRIVER_CONTRACT_VERSION,
  RendererMountPurpose,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

import celestialCircusUrl from '../.fixtures/celestial-circus-4.2.zip?url'
import spineboyUrl from '../.fixtures/spineboy-4.2.zip?url'
import driverLocales from './locales'
import SpineMount from './mount/SpineMount.vue'

import { SPINE_MODEL_CELESTIAL_CIRCUS, SPINE_MODEL_SPINEBOY } from './catalog'
import { probeSpineFile } from './import-probe'
import { SPINE_DRIVER_ID } from './manifest'
import { spineSession } from './session'
import { writeProfileBody } from './storage'

import '@fontsource-variable/dm-sans/index.css'
import '@unocss/reset/tailwind.css'

const PROFILE_ID = 'default'

const SAMPLES = [
  {
    sample: SPINE_MODEL_SPINEBOY,
    sampleUrl: spineboyUrl,
    modelId: 'spineboy-render-e2e',
    slug: 'spineboy',
    profileScale: 0.55,
  },
  {
    sample: SPINE_MODEL_CELESTIAL_CIRCUS,
    sampleUrl: celestialCircusUrl,
    modelId: 'celestial-circus-render-e2e',
    slug: 'celestial-circus',
    profileScale: 0.25,
  },
] as const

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
  const bytes = new Map<string, Uint8Array>()
  return {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async <T>(key: string, value: T) => {
      values.set(key, value)
    },
    getBytes: async (key: string) => bytes.get(key),
    setBytes: async (key: string, value: Uint8Array) => {
      bytes.set(key, value)
    },
    remove: async (key: string) => {
      values.delete(key)
      bytes.delete(key)
    },
    keys: async () => [
      ...values.keys(),
      ...bytes.keys(),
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
          message: 'The Spine render lane has no host cue channel',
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
      windowKind: HostWindowKind.STAGE,
      debug: {},
    },
  }
}

let app: App | undefined
let root: HTMLElement | undefined

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = undefined
  root = undefined
  spineSession.detach()
  document.body.style.margin = ''
  document.body.style.background = ''
})

describe('the Spine driver renders the downloadable samples', () => {
  it.each(SAMPLES)('downloads $sample.name, imports it, delivers a LOAD cue to the shipped mount and paints real pixels', async ({ sample, sampleUrl, modelId, slug, profileScale }) => {
    await page.viewport(600, 720)
    document.body.style.margin = '0'
    document.body.style.background = '#0a0a0a'

    const storage = createMemoryStorage()
    const services = createServices(storage)
    spineSession.attach({ services })

    // 1. The staged archive is the bytes the picker's "Available to download" row would obtain.
    const response = await fetch(sampleUrl)
    expect(response.ok).toBe(true)
    const file = new File([await response.arrayBuffer()], sample.fileName, { type: 'application/zip' })
    expect(file.size).toBeGreaterThan(0)

    // 2. The driver's own probe → confirm path (what the host's import panel runs).
    const probed = await probeSpineFile({
      input: {
        files: [file],
      },
      storage,
      driverId: SPINE_DRIVER_ID,
      notify: () => {},
    })
    expect(probed.ok).toBe(true)
    if (!probed.ok)
      throw new Error(probed.error.message)
    expect(probed.value.parts[0]?.meta).toMatchObject({ spineVersion: '4.2', variantCount: 1, textureCount: 1 })

    const committed = await probed.value.confirmImport({
      selections: [
        { partIndex: 0, modelId, profileId: PROFILE_ID },
      ],
    })
    expect(committed.ok).toBe(true)
    if (!committed.ok)
      throw new Error(committed.error.message)

    // Both official rigs are authored at native scale (a Spine root-relative model has no model0 fit factor),
    // so the imported profile would crop them in a 480×640 stage. The same profile scale a user would set in
    // Appearance frames the whole character for the screenshot.
    await writeProfileBody(storage, modelId, PROFILE_ID, { scale: profileScale })

    // 3. The shipped mount, the driver's window session, and one LOAD cue through the cue layer.
    root = document.createElement('div')
    root.style.cssText = 'position: fixed; left: 0; top: 0; width: 480px; height: 640px; background: radial-gradient(circle at 50% 38%, #2c3440, #0b0d12 72%);'
    document.body.append(root)

    const states: RendererMountReadinessState[] = []
    const mountErrors: string[] = []
    let firstFrames = 0
    app = createApp({
      render: () => h(SpineMount, {
        mountId: 'spine-render-e2e',
        purpose: RendererMountPurpose.ACTING,
        surface: RendererMountSurfaceKind.ACTING,
        paused: false,
        visible: true,
        onStateChange: (state: RendererMountReadinessState) => states.push(state),
        onFirstFrame: () => {
          firstFrames += 1
        },
        onError: (failure: { message?: string }) => {
          mountErrors.push(failure?.message ?? String(failure))
        },
      }),
    })
    app.mount(root)

    await vi.waitFor(() => expect(spineSession.allMounts()).toHaveLength(1), { timeout: 15_000 })
    const mount = spineSession.allMounts()[0]
    const ack = await mount.sink.handle({
      cues: [
        { kind: CueKind.LOAD, modelId, profileId: PROFILE_ID },
      ],
      source: CueSource.HOST,
      override: true,
      nonce: 1,
      at: Date.now(),
      target: {
        modelDriverId: SPINE_DRIVER_ID,
        surface: RendererMountSurfaceKind.ACTING,
        purpose: RendererMountPurpose.ACTING,
      },
    })
    expect(ack.ok, ack.ok ? '' : ack.error.message).toBe(true)
    if (!ack.ok)
      throw new Error(ack.error.message)
    expect(ack.value.results[0], JSON.stringify(ack.value.results)).toMatchObject({ status: 'resolved' })
    expect(ack.value.handled).toBe(true)

    await vi.waitFor(
      () => expect(`${states.join(',')} :: ${mountErrors.join('; ')}`).toContain('model-loaded'),
      { timeout: 30_000 },
    )
    expect(states).toContain('ready-for-model')
    expect(states).not.toContain('model-error')
    expect(states).not.toContain('mount-error')

    // 4. Pixel proof: opaque, coloured pixels on the WebGL canvas (not a blank or all-white frame).
    await vi.waitFor(() => expect(firstFrames).toBeGreaterThan(0), { timeout: 15_000 })
    const canvas = root.querySelector('canvas')
    expect(canvas).toBeTruthy()
    expect(canvas?.width ?? 0).toBeGreaterThan(0)

    const off = document.createElement('canvas')
    await vi.waitFor(() => {
      const canvasNow = root!.querySelector('canvas')!
      off.width = canvasNow.width
      off.height = canvasNow.height
      const ctx = off.getContext('2d')!
      ctx.clearRect(0, 0, off.width, off.height)
      ctx.drawImage(canvasNow, 0, 0)
      const { data } = ctx.getImageData(0, 0, off.width, off.height)
      let opaque = 0
      let colored = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 8) {
          opaque += 1
          if (data[i] <= 245 || data[i + 1] <= 245 || data[i + 2] <= 245)
            colored += 1
        }
      }
      expect(colored, `opaque pixels: ${opaque}/${data.length / 4}`).toBeGreaterThan(data.length / 4 * 0.001)
    }, { timeout: 20_000 })

    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await page.screenshot({ element: root, path: `artifacts/model-driver-spine-${slug}-rendered.png` })
  }, 180_000)
})
