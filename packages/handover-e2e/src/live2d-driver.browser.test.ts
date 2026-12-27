/**
 * The Live2D pilot in a real browser (handover plan §8.2 + §10.7): every component below
 * is production code — the driver's REAL plugin manifest and REAL built manager artifact
 * (`dist/manager.js`, same file Electron main imports), the real `model-drivers` hook, the
 * real driver registry, the real protocol, the real provider entry (`./provider`), the
 * driver's REAL import entry (`./import`, the host panel's half) reading a REAL Cubism 4
 * archive (Hiyori), the real mount component (`Live2DMount.vue`) behind the real stage-ui
 * frame (`MountHost.vue`) — rendering into a REAL WebGL context (SwiftShader) with the
 * REAL Cubism core script.
 *
 * What is mocked is exactly the app infrastructure, and only that: the Electron windows and
 * their IPC (the `stage-renderer-sdk` in-process host stands in, same service, same
 * adapter), the settings/i18n stores, and where the driver's bytes persist (the harness
 * storage port instead of IndexedDB). This is the automated half of the §10.7 matrix the
 * plan reserved for manual Electron runs.
 *
 * NOTICE ordering law: nothing Pixi-importing may load before `window.Live2DCubismCore`
 * exists. The mount module is the Pixi carrier, and it only enters through the loader
 * table inside the mount component flow — after the script injection below, never at file
 * scope. `MountHost.vue` itself is Pixi-free (it lazy-loads the mount); the provider and
 * manager modules are too.
 */

import type { SpeechAnalysisFrame } from '@proj-airi/multimodal-sdk'
import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { DriverLoaderTable, ModelDriverAdapter, RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'
import type { InProcessHost, InProcessWindow } from '@proj-airi/stage-renderer-sdk/testing'

import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import {
  LIVE2D_DRIVER_ID,
  LIVE2D_IMPORT_SPECIFIER,
  LIVE2D_MANAGER_SPECIFIER,
  LIVE2D_MOUNT_SPECIFIER,
  LIVE2D_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-live2d'
import {
  AUDIO_HOST_SDK_IDENTITY,
  audioHostDeclarationSupports,
  createAudioHostClient,
  getSpeechFrameBus,
} from '@proj-airi/multimodal-sdk'
import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import {
  CueKind,
  CueRejection,
  CueSource,
  ModelDriverEntryKind,
  RendererMountReadinessState as Readiness,
  RendererMountPurpose,
  RendererMountSurfaceKind,
} from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

// The manifest the SHIP carries — not a test re-typing of it. Grammar validation below
// reads the same bytes §8.2 promises the pilot would publish.
import live2dPluginManifest from '../../model-driver-live2d/airi_plugin_manifest.json'

import { startDiscoveredWebPlatform } from './support/web-platform-tab'

const STORE_KEY = 'airi:handover-e2e:live2d:v1'

const quiet = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

let baseUrl = ''
let platform: PluginPlatform
let hook: ReturnType<typeof createDriversSdkHook>
let host: InProcessHost
let stageWindow: InProcessWindow
let modelId = ''
let profileId = ''
let app: ReturnType<typeof createApp> | undefined
let element: HTMLElement | undefined

// NOTICE: readiness alone cannot tell a broken mount from a slow one: MOUNT_ERROR is
// generic, while the specific cause arrives on a separate `error` event (Live2DMount
// wraps the real throw). Collect it so a timeout prints the driver's own words.
const mountFailures: Array<{ code: string, message: string }> = []

/** The app's renderer-side table rows for this driver, pointed at the driver's modules. */
const live2dLoaders: DriverLoaderTable = {
  resolve: (kind, specifier) => {
    if (kind === ModelDriverEntryKind.PROVIDER && specifier === LIVE2D_PROVIDER_SPECIFIER)
      return async () => await import('@proj-airi/model-driver-live2d/provider')
    if (kind === ModelDriverEntryKind.MOUNT && specifier === LIVE2D_MOUNT_SPECIFIER)
      return async () => await import('@proj-airi/model-driver-live2d/mount')
    if (kind === ModelDriverEntryKind.IMPORT && specifier === LIVE2D_IMPORT_SPECIFIER)
      return async () => await import('@proj-airi/model-driver-live2d/import')
    return undefined
  },
  specifiers: (kind) => {
    if (kind === ModelDriverEntryKind.PROVIDER)
      return [LIVE2D_PROVIDER_SPECIFIER]
    if (kind === ModelDriverEntryKind.MOUNT)
      return [LIVE2D_MOUNT_SPECIFIER]
    if (kind === ModelDriverEntryKind.IMPORT)
      return [LIVE2D_IMPORT_SPECIFIER]
    return []
  },
}

function stageCss(): void {
  // The frame's classes are UnoCSS utilities, which this bare page does not compile; the
  // renderer measures its container, so the box has to have real layout size by CSS law.
  const style = document.createElement('style')
  style.textContent = '.handover-stage, .handover-stage div { width: 480px; height: 640px; }'
  document.head.append(style)
}

function mountStage(adapter: ModelDriverAdapter, states: RendererMountReadinessState[]): void {
  mountFailures.length = 0
  element = document.createElement('div')
  element.className = 'handover-stage'
  element.style.position = 'fixed'
  element.style.left = '0'
  element.style.top = '0'
  document.body.append(element)
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en: {} },
  })
  app = createApp(() => h(MountHost, {
    adapter,
    driverId: LIVE2D_DRIVER_ID,
    surface: RendererMountSurfaceKind.ACTING,
    purpose: RendererMountPurpose.ACTING,
    model: { modelId, profileId },
    onStateChange: (state: RendererMountReadinessState) => states.push(state),
    onError: (failure: { code: string, message: string }) => mountFailures.push(failure),
    onLoadFailed: (message: string) => mountFailures.push({
      code: 'load-failed',
      message: String(message),
    }),
    onCueRejected: (payload: { index: number, kind: string, reason: string }) => mountFailures.push({
      code: `cue-rejected:${payload.kind}`,
      message: payload.reason,
    }),
  }))
  app.use(i18n)
  app.mount(element)
}

beforeAll(async () => {
  const fixtures = await commands.getFixtures()
  baseUrl = fixtures.baseUrl
  stageCss()

  // The same `<script>` law every app page uses: the core global must pre-exist.
  await new Promise<void>((res, rej) => {
    const script = document.createElement('script')
    script.src = `${baseUrl}/live2d/live2dcubismcore.min.js`
    script.onload = () => res()
    script.onerror = () => rej(new Error('the Cubism core fixture failed to load'))
    document.head.append(script)
  })

  // The platform lane, exactly as the tamagotchi main composes it: bundled source with the
  // REAL manifest and the REAL built manager artifact, the drivers hook, `ensureLoaded`
  // before the registry loads the table (the table IS the ask, §5.4).
  platform = createPlatform({
    store: createStoragePolicyStore(localStorage, STORE_KEY),
    log: quiet,
    byteTimeoutMs: 30_000,
  })
  platform.addSource(createBundledSource('bundled', [
    {
      manifest: live2dPluginManifest as never,
      load: async () => await import('@proj-airi/model-driver-live2d/manager'),
    },
  ]))
  hook = createDriversSdkHook(quiet)
  platform.registerSdkHook('model-drivers', hook.hook)
  await platform.start()
  await platform.ensureLoaded(LIVE2D_DRIVER_ID)

  host = await createInProcessHost({
    table: hook.tableEntries(),
    extraLoaders: live2dLoaders,
  })
  hook.bind(host.service.registry)
})

afterAll(async () => {
  app?.unmount()
  element?.remove()
  await host?.close()
  localStorage.removeItem(STORE_KEY)
})

describe('the pilot contribution is the shipped one', () => {
  it('the real manifest and the real entry agree on identity (§8.2), and the grammar passes', () => {
    expect(live2dPluginManifest.id).toBe(LIVE2D_DRIVER_ID)
    expect(live2dPluginManifest.sdkKeys).toContain('model-drivers')
    // The built manager artifact exports the pair the hook law demands, BY CONSTRUCTION.
    expect(hook.tableEntries()).toEqual([
      expect.objectContaining({
        driverId: LIVE2D_DRIVER_ID,
        managerSpecifier: LIVE2D_MANAGER_SPECIFIER,
      }),
    ])
    const record = platform.view().find(item => item.address === LIVE2D_DRIVER_ID)
    expect(record?.validation.status).toBe('ok')
    expect(record?.sdkStatuses['model-drivers']).toBe('handed-off')
  })

  it('the registry loaded the declaration the manifest makes', () => {
    expect(host.service.registry.isKnown(LIVE2D_DRIVER_ID)).toBe(true)
    expect(host.service.registry.isEnabled(LIVE2D_DRIVER_ID)).toBe(true)
    const manifest = host.service.registry.manifestOf(LIVE2D_DRIVER_ID)
    expect(manifest?.capabilities.cues).toContain(CueKind.CAPTURE)
    expect(manifest?.capabilities.prompt).toBe(true)
  })
})

describe('a real archive runs through the real chain', () => {
  it('the provider entry comes up and answers a real list-models', async () => {
    stageWindow = await host.openWindow('w-main')
    const started = await stageWindow.adapter.ensureEntry(LIVE2D_DRIVER_ID)
    expect(started.ok).toBe(true)

    // The provider-side proof of attach, over the real channel: the manager's list-models
    // control call round-trips only once the entry has attached its services.
    await vi.waitFor(async () => {
      const rows = await host.service.registry.refreshRows(LIVE2D_DRIVER_ID)
      expect(rows.ok).toBe(true)
    }, { timeout: 30_000 })
  })

  it('the production import entry probes, the adapter mints, and the commit lands in rows', async () => {
    const built = await stageWindow.adapter.importEntry(LIVE2D_DRIVER_ID)
    expect(built.ok).toBe(true)
    if (!built.ok)
      throw new Error(built.error.message)
    if (!built.value)
      throw new Error('the live2d driver ships an import entry; the manifest says so')

    const response = await fetch(`${baseUrl}/live2d/hiyori_free_zh.zip`)
    const zip = await response.blob()
    const file = new File([zip], 'hiyori_free_zh.zip', { type: 'application/zip' })

    const probed = await built.value.probe({
      files: [file],
    })
    expect(probed.ok).toBe(true)
    if (!probed.ok)
      throw new Error(probed.error.message)
    expect(probed.value.confidence).toBeGreaterThan(0.5)
    expect(probed.value.parts.length).toBeGreaterThan(0)

    // Host-owned identities, the RFC's minting law: the driver persists under these only.
    modelId = stageWindow.adapter.mintModelId()
    profileId = stageWindow.adapter.mintProfileId()
    const committed = await probed.value.confirmImport({
      selections: [
        { partIndex: 0, modelId, profileId },
      ],
      input: {
        files: [file],
      },
    })
    expect(committed.ok).toBe(true)
    if (!committed.ok)
      throw new Error(committed.error.message)
    expect(committed.value.entries[0]?.result.ok).toBe(true)

    // The `models-changed` notify rode the real channel back: the registry rows appear
    // without any test-privileged refresh.
    await vi.waitFor(
      () => expect(host.service.registry.getRows(LIVE2D_DRIVER_ID).map(row => row.modelId)).toContain(modelId),
      { timeout: 20_000 },
    )

    // And the record the driver wrote is a real Hiyori reading, not an echo of the input.
    const { readLive2DModel } = await import('@proj-airi/model-driver-live2d/provider')
    const record = await readLive2DModel(modelId)
    expect(record?.settingsFile).toMatch(/\.model3\.json$/i)
    expect(record?.byteSize ?? 0).toBeGreaterThan(100_000)
    expect(record?.motions.length ?? 0).toBeGreaterThan(0)
  })

  it('refuses a cue addressed to no mount: NO_TARGET over the real protocol', async () => {
    // Nothing is mounted yet at this point in the file, and this is the production call
    // shape: the adapter mints the envelope, the manager routes, the provider answers.
    const receipt = await stageWindow.adapter.cues.send({
      cues: [
        { kind: CueKind.CAPTION, text: 'nobody is mounted', utteranceId: 'e2e-no-target' },
      ],
      source: CueSource.HOST,
      override: true,
      target: { modelDriverId: LIVE2D_DRIVER_ID, surface: RendererMountSurfaceKind.ACTING, purpose: RendererMountPurpose.ACTING },
    })
    expect(receipt.ok).toBe(true)
    if (!receipt.ok)
      throw new Error(receipt.error.message)
    const ack = await receipt.value.settled
    // A delivery with no target is an ANSWER, not a transport failure (provider.ts:288).
    expect(ack.ok).toBe(true)
    if (!ack.ok)
      throw new Error(ack.error.message)
    expect(ack.value.handled).toBe(false)
    const outcome = ack.value.results[0]
    expect(outcome?.status).toBe('rejected')
    expect(outcome?.status === 'rejected' && outcome.reason).toBe(CueRejection.NO_TARGET)
  })
})

describe('the real mount renders and answers cues', () => {
  const states: RendererMountReadinessState[] = []

  it('the production frame walks to MODEL_LOADED with a real WebGL canvas', async () => {
    mountStage(stageWindow.adapter, states)

    // The §10.7 readiness walk, asserted: mounting -> ready-for-model ->
    // loading-model -> model-loaded. NOTICE: polling is hand-rolled because mount
    // failure is terminal — the driver emits `error` just after MOUNT_ERROR. The 30s
    // ceiling is backstop-only: a warm walk takes ~370ms with assets staged; it
    // covers cold transforms and slow CI.
    const t0 = Date.now()
    while (!states.includes(Readiness.MODEL_LOADED)) {
      if (mountFailures.length > 0) {
        await new Promise(r => setTimeout(r, 400))
        throw new Error(`mount reported: ${mountFailures.map(f => `${f.code}: ${f.message}`).join(' | ')}`)
      }
      if (Date.now() - t0 > 30_000)
        throw new Error(`timed out; states=${states.join('>')} no failure reported`)
      await new Promise(r => setTimeout(r, 250))
    }
    expect(states).toContain(Readiness.READY_FOR_MODEL)
    expect(states.indexOf(Readiness.MOUNTING)).toBeLessThan(states.indexOf(Readiness.MODEL_LOADED))
    expect(states).not.toContain(Readiness.MOUNT_ERROR)
    expect(states).not.toContain(Readiness.MODEL_ERROR)

    const canvas = element?.querySelector('canvas')
    expect(canvas).toBeTruthy()
    expect(canvas?.width ?? 0).toBeGreaterThan(0)

    // Visual proof without the capture cue: copy the drawing buffer through a 2D canvas
    // and count pixels. `preserveDrawingBuffer: true` (view.ts start()) makes reading the
    // buffer legal outside the render callback. Asserting below the driver means a broken
    // cue cannot mask or invent a picture.
    const pixels = await new Promise<{ colored: number, total: number }>((resolve) => {
      const off = document.createElement('canvas')
      off.width = canvas!.width
      off.height = canvas!.height
      const ctx = off.getContext('2d')!
      ctx.drawImage(canvas!, 0, 0)
      const { data } = ctx.getImageData(0, 0, off.width, off.height)
      let colored = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 8 && (!(data[i] > 245) || !(data[i + 1] > 245) || !(data[i + 2] > 245)))
          colored++
      }
      resolve({ colored, total: data.length / 4 })
    })
    // The stage is 480x640; Hiyori fills most of it. Two percent is a floor far under what
    // the model paints and far above what a blank canvas could fake with AA dust.
    expect(pixels.colored / pixels.total).toBeGreaterThan(0.02)

    // The shot itself, for a human to look at: Playwright's own capture of the live page,
    // resolved against the worker cwd, i.e. under packages/handover-e2e/src/artifacts/.
    await page.screenshot({ path: 'artifacts/live2d-model-loaded.png' })
  })

  it('captured bytes are an image: the model actually drew', async () => {
    const receipt = await stageWindow.adapter.cues.send({
      cues: [
        { kind: CueKind.CAPTION, text: 'handover', utteranceId: 'e2e-capture' },
        { kind: CueKind.CAPTURE },
      ],
      source: CueSource.USER,
      override: false,
      target: { modelDriverId: LIVE2D_DRIVER_ID, surface: RendererMountSurfaceKind.ACTING, purpose: RendererMountPurpose.ACTING },
    })
    expect(receipt.ok).toBe(true)
    if (!receipt.ok)
      throw new Error(receipt.error.message)
    const ack = await receipt.value.settled
    expect(ack.ok && ack.value.handled).toBe(true)
    if (!ack.ok)
      throw new Error(ack.error.message)

    const capture = ack.value.results[1]?.status === 'resolved'
      ? ack.value.results[1]?.value as { mime?: string, data?: ArrayBuffer, width?: number, height?: number } | undefined
      : undefined
    expect(capture?.mime).toMatch(/^image\//)
    expect(capture?.data?.byteLength ?? 0).toBeGreaterThan(2_000)
    expect(capture?.width ?? 0).toBeGreaterThan(0)
    // PNG magic, because `mime` alone could lie.
    const head = new Uint8Array(capture?.data ?? new ArrayBuffer(8))
    expect([head[0], head[1], head[2]]).toEqual([0x89, 0x50, 0x4E])

    // The artifact that IS the claim: the driver's own capture bytes, saved untouched
    // (transparent background, model only) next to the page shots via the node-side command.
    const pngBytes = new Uint8Array(capture?.data ?? new ArrayBuffer(0))
    let binary = ''
    for (let i = 0; i < pngBytes.length; i += 0x8000)
      binary += String.fromCharCode(...Array.from(pngBytes.subarray(i, i + 0x8000)))
    await commands.saveArtifact({
      name: 'live2d-cue-capture.png',
      base64: btoa(binary),
    })

    // The caption is on stage at this moment (the bundled cue above): this shot is the human
    // view of the pixi-native `Text` rendering, which is precisely what the missing
    // `BatchRenderer` plugin used to break.
    await page.screenshot({ path: 'artifacts/live2d-caption-capture.png' })
  })

  it('expressions apply when they exist; unknown keys refuse per-slot, never as a failure', async () => {
    const { readLive2DModel } = await import('@proj-airi/model-driver-live2d/provider')
    const record = await readLive2DModel(modelId)
    const known = record?.expressions[0]?.key
    const cues = [
      ...(known
        ? [
            { kind: CueKind.EXPRESSION, key: known } as const,
          ]
        : []),
      { kind: CueKind.EXPRESSION, key: 'no-such-expression-9000' } as const,
    ]
    const receipt = await stageWindow.adapter.cues.send({
      cues,
      source: CueSource.USER,
      override: false,
      target: { modelDriverId: LIVE2D_DRIVER_ID, surface: RendererMountSurfaceKind.ACTING, purpose: RendererMountPurpose.ACTING },
    })
    expect(receipt.ok).toBe(true)
    if (!receipt.ok)
      throw new Error(receipt.error.message)
    const ack = await receipt.value.settled
    expect(ack.ok).toBe(true)
    if (!ack.ok)
      throw new Error(ack.error.message)
    const offset = known ? 1 : 0
    if (known)
      expect(ack.value.results[0]?.status).toBe('resolved')
    // A refusal is an answer, not a failure (`handled: false`, per the cue contract).
    const refused = ack.value.results[offset]
    expect(refused?.status).toBe('rejected')
    // `reason` exists only on the rejected arm: narrow through the discriminant.
    expect(refused?.status === 'rejected' && refused.reason).toBe(CueRejection.UNKNOWN_KEY)
    expect(ack.value.handled).toBe(false)
  })
})

describe('the platform mirrors into the registry and back', () => {
  it('disable follows the platform: the flag, the snapshot, and a refused mount', async () => {
    await platform.disable(LIVE2D_DRIVER_ID)
    expect(host.service.registry.isEnabled(LIVE2D_DRIVER_ID)).toBe(false)

    await host.scheduler.advance(1_000)
    expect(host.snapshot()?.enabled[LIVE2D_DRIVER_ID]).toBe(false)

    // A fresh window cannot address a driver the platform disowns.
    const second = await host.openWindow('w-after-disable')
    const refused = await second.adapter.registerMount({
      driverId: LIVE2D_DRIVER_ID,
      surface: RendererMountSurfaceKind.ACTING,
      purpose: RendererMountPurpose.ACTING,
    })
    expect(refused.ok).toBe(false)
    await second.close()
  })

  it('re-enable restores, and the second mount renders from the same stored bytes', async () => {
    await platform.enable(LIVE2D_DRIVER_ID)
    await platform.ensureLoaded(LIVE2D_DRIVER_ID)
    expect(host.service.registry.isEnabled(LIVE2D_DRIVER_ID)).toBe(true)

    app?.unmount()
    app = undefined
    element?.remove()
    const states: RendererMountReadinessState[] = []
    mountStage(stageWindow.adapter, states)
    await vi.waitFor(() => expect(states).toContain(Readiness.MODEL_LOADED), { timeout: 30_000 })
    // The same picture a second time, from stored bytes only: the remount artifact is what
    // proves persistence reproduced the render, not the first mount's luck.
    await page.screenshot({ path: 'artifacts/live2d-remount.png' })
  })
})

interface AudioHostTabSnapshot {
  status: 'idle' | 'starting' | 'running' | 'failed' | 'stopped'
  error: string | null
  instanceId: string | null
  role: string | null
  masterInstanceId: string | null
  audioContextState: AudioContextState | null
  clipDurationSeconds: number | null
}

async function waitForRunningAudioHostTab(tabId: number): Promise<AudioHostTabSnapshot> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const snapshot = await commands.evaluateBrowserTab({
      tabId,
      expression: 'window.__live2dAudioHostTab?.snapshot()',
    }) as AudioHostTabSnapshot | undefined
    if (snapshot?.status === 'failed')
      throw new Error(`The audio-host tab failed to start: ${snapshot.error ?? 'no error was recorded'}`)
    if (snapshot?.status === 'running')
      return snapshot
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('The audio-host tab did not become ready within 30 seconds.')
}

describe('a playback audio host in another tab drives the Live2D window through the SDK speech port', () => {
  it('discovers the slave, pulls derived frames over the platform grant, and delivers them via HostServices.speech', async () => {
    const webPlatform = await startDiscoveredWebPlatform([])
    expect(webPlatform.role).toBe('master')

    let tabId: number | undefined
    let client: ReturnType<typeof createAudioHostClient> | undefined
    let releaseSession: (() => Promise<void>) | undefined
    let withdrawGrant: (() => Promise<unknown>) | undefined
    let stopFrames: (() => void) | undefined
    let stopEnd: (() => void) | undefined
    let stopDriverSpeech: (() => void) | undefined

    try {
      tabId = await commands.openBrowserTab('/src/support/live2d-audio-host-tab.html')
      await vi.waitFor(async () => {
        expect(await commands.evaluateBrowserTab({
          tabId: tabId!,
          expression: 'Boolean(window.__live2dAudioHostTab)',
        })).toBe(true)
      }, { timeout: 30_000, interval: 100 })

      // A trusted click in the second tab unlocks its AudioContext and runs the real
      // analyzer over its local playback graph.
      await commands.clickBrowserTab({ tabId, selector: '#start-live2d-audio-host' })
      const audioHostTab = await waitForRunningAudioHostTab(tabId)
      expect(audioHostTab.role).toBe('slave')
      expect(audioHostTab.masterInstanceId).toBe(webPlatform.instanceId)
      expect(audioHostTab.audioContextState).toBe('running')
      expect(audioHostTab.clipDurationSeconds ?? 0).toBeGreaterThan(0.5)

      // The model tab must be foreground again for its requestAnimationFrame pipeline
      // to keep drawing while the audio host continues in the background tab.
      await commands.focusTestPage()

      const audioHostRequest = {
        sourceClass: 'playback',
        analysisKind: 'speech',
      } as const
      await vi.waitFor(async () => {
        const enumeration = await webPlatform.enumerate()
        expect(enumeration.sdks.some(entry =>
          entry.identity === AUDIO_HOST_SDK_IDENTITY
          && entry.platformInstanceId === audioHostTab.instanceId
          && entry.state === 'Active'
          && audioHostDeclarationSupports(entry.declaration, audioHostRequest),
        )).toBe(true)
      }, { timeout: 10_000, interval: 100 })

      const enumeration = await webPlatform.enumerate()
      const hostEntry = enumeration.sdks.find(entry =>
        entry.identity === AUDIO_HOST_SDK_IDENTITY
        && entry.platformInstanceId === audioHostTab.instanceId
        && entry.state === 'Active'
        && audioHostDeclarationSupports(entry.declaration, audioHostRequest),
      )
      expect(hostEntry).toBeDefined()
      if (!hostEntry)
        throw new Error('The audio host did not appear in the platform enumeration.')
      expect(enumeration.members.find(member => member.instanceId === audioHostTab.instanceId)).toMatchObject({
        reachability: 'reachable',
        roles: ['slave'],
      })

      const communication = await webPlatform.requestCommunication({
        platformInstanceId: hostEntry.platformInstanceId,
        sdkIdentity: hostEntry.identity,
      })
      expect(communication.outcome).toBe('granted')
      if (communication.outcome !== 'granted')
        throw new Error(`The platform did not grant audio-host communication: ${communication.reason}`)
      withdrawGrant = () => communication.grant.withdraw()

      client = createAudioHostClient({
        exchange: bytes => communication.grant.exchange(bytes),
      })
      const requested = await client.request(audioHostRequest)
      expect(requested.outcome).toBe('accepted')
      if (requested.outcome !== 'accepted')
        throw new Error(`The audio host did not accept the request: ${requested.reason}`)

      const session = requested.session
      releaseSession = session.release

      // The Live2D window's own SDK service container: this is the read-only
      // HostServices.speech port the mount subscribes to. No driver internals.
      const driverSpeech = stageWindow.adapter.servicesFor(LIVE2D_DRIVER_ID)?.speech
      expect(driverSpeech).toBeDefined()
      if (!driverSpeech)
        throw new Error('The Live2D driver window has no HostServices.speech port.')
      const driverFrames: SpeechAnalysisFrame[] = []
      stopDriverSpeech = driverSpeech.subscribe(frame => driverFrames.push(frame))

      const frames: SpeechAnalysisFrame[] = []
      const endReasons: string[] = []
      stopEnd = session.subscribeEnd(reason => endReasons.push(reason))
      stopFrames = session.subscribeFrames((frame) => {
        frames.push(frame)
        // The same public window bus the Live2D mount's HostServices.speech subscribes
        // to; the frame itself came from the other tab's granted audio-host session.
        getSpeechFrameBus().publish(frame)
      })

      await vi.waitFor(() => {
        expect(frames.length).toBeGreaterThan(20)
        expect(Math.max(...frames.map(frame => frame.rms))).toBeGreaterThan(0.005)
        expect(Math.max(...frames.map(frame => frame.mouthOpen ?? 0))).toBeGreaterThan(0.02)
      }, { timeout: 20_000, interval: 100 })

      expect(driverFrames).toEqual(frames)
      expect(Math.max(...driverFrames.map(frame => frame.mouthOpen ?? 0))).toBeGreaterThan(0.02)

      await page.screenshot({ path: 'artifacts/live2d-speech-audio-host.png' })

      stopFrames()
      stopFrames = undefined
      await releaseSession()
      releaseSession = undefined
      expect(endReasons).toEqual(['released'])
    }
    finally {
      stopFrames?.()
      stopEnd?.()
      stopDriverSpeech?.()
      await releaseSession?.()
      await client?.dispose()
      await withdrawGrant?.()
      if (tabId !== undefined) {
        await commands.evaluateBrowserTab({
          tabId,
          expression: 'window.__live2dAudioHostTab?.stop()',
        }).catch(() => {})
        await commands.closeBrowserTab(tabId)
      }
      await webPlatform.stop()
    }
  }, 60_000)
})
