/**
 * All four model drivers through one real platform, in a real browser (handover plan §8.2
 * parity across the family, §10.5's E2E-4 on the web lane, §10.6's driver-key reload).
 *
 * The Live2D suite owns the pixel golden — a real mount rendering under SwiftShader. This
 * one extends the PLATFORM law to the whole family: the four shipped `airi_plugin_manifest
 * .json` files are the records, the managers are the real modules, one `model-drivers`
 * hook mirrors them all into one real registry, and the three drivers the pilot does not
 * run answer real channel traffic: entry bring-up, row sync, the production import
 * contract over synthetic model bytes (the same byte shapes each driver's own Node suite
 * builds), and a cue addressed to nothing rejected as NO_TARGET over the wire.
 *
 * What deliberately stays mocked: Electron windows (the `stage-renderer-sdk`
 * in-process host stands in, same services, same adapter), and disk (driver bytes live in
 * the harness storage port). VRM/Spine/MMD sources are imported by path because this
 * package declares only the live2d dependency — vite's fs.allow makes that the same
 * source tree the app bundles. Live2D appears here only at the manifest/hand-off level;
 * its entry, session and mount belong to its own file, whose page-global session singleton
 * must stay single-tenant in this shared page.
 *
 * The VRM file ends by mounting for real: `AvatarSample_B.vrm` — the app's own preset
 * vessel, a real 27 MB VRoid export served from the same asset copies the apps bundle —
 * commits through the production import contract, renders through the driver's own
 * `VRMMount.vue` behind the production `MountHost.vue`, and the screenshot proves
 * pixels: the sibling of the live2d golden. (The byte-built renderable glb the import
 * contract uses also parses straight through `VRMView.load` — asserted in the same file.)
 * Spine and MMD mounts stay unrendered here: their runtimes load only through mount
 * modules, and a pixi-spine/pixi3-mmd asset needs real atlas textures and PMX geometry
 * beyond what a byte fixture earns honestly; the drivers' own suites and the apps own
 * those render paths.
 */

import type { PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { DriverLoaderTable, RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'
import type { InProcessHost, InProcessWindow } from '@proj-airi/stage-renderer-sdk/testing'

import MountHost from '@proj-airi/stage-ui/components/scenes/MountHost.vue'

import { LIVE2D_DRIVER_ID, LIVE2D_IMPORT_SPECIFIER, LIVE2D_MANAGER_SPECIFIER, LIVE2D_PROVIDER_SPECIFIER } from '@proj-airi/model-driver-live2d'
import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { CueKind, CueRejection, CueSource, ModelDriverEntryKind, RendererMountReadinessState as Readiness, RendererMountPurpose, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { commands, page } from 'vitest/browser'
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'

// The manifests the SHIP carries, not re-typed fixtures (§8.2 identity law applies to all four).
import live2dManifest from '../../model-driver-live2d/airi_plugin_manifest.json'
import mmdManifest from '../../model-driver-mmd/airi_plugin_manifest.json'
import spineManifest from '../../model-driver-spine/airi_plugin_manifest.json'
import vrmManifest from '../../model-driver-vrm/airi_plugin_manifest.json'

import { MMD_DRIVER_ID, MMD_IMPORT_SPECIFIER, MMD_MANAGER_SPECIFIER, MMD_PROVIDER_SPECIFIER } from '../../model-driver-mmd/src/manifest'
import { SPINE_DRIVER_ID, SPINE_IMPORT_SPECIFIER, SPINE_MANAGER_SPECIFIER, SPINE_PROVIDER_SPECIFIER } from '../../model-driver-spine/src/manifest'
import { VRM_DRIVER_ID, VRM_IMPORT_SPECIFIER, VRM_MANAGER_SPECIFIER, VRM_MOUNT_SPECIFIER, VRM_PROVIDER_SPECIFIER } from '../../model-driver-vrm/src/manifest'
import { captureState } from './support/capture'
import { buildMmdArchive, buildRenderableVrmGlb, buildSpineArchive, buildVrmGlb, fileFrom } from './support/driver-fixtures'

const STORE_KEY = 'airi:handover-e2e:drivers-platform:v1'

const quiet = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

interface DriverRow {
  id: string
  managerSpecifier: string
  providerSpecifier: string
  importSpecifier: string
  manifest: { id?: string, sdkKeys?: string[] }
  /** The live2d manager must stay the built artifact (the pilot's claim, §8.1). */
  loadManager: () => Promise<unknown>
  loadProvider?: () => Promise<unknown>
  loadImport?: () => Promise<unknown>
}

const DRIVERS: DriverRow[] = [
  {
    id: LIVE2D_DRIVER_ID,
    managerSpecifier: LIVE2D_MANAGER_SPECIFIER,
    providerSpecifier: LIVE2D_PROVIDER_SPECIFIER,
    importSpecifier: LIVE2D_IMPORT_SPECIFIER,
    manifest: live2dManifest,
    loadManager: async () => await import('@proj-airi/model-driver-live2d/manager'),
    // NOTICE: no provider/import loaders here — live2d's entry belongs to its own file;
    // registering them would tempt a second session onto a page-global singleton.
  },
  {
    id: VRM_DRIVER_ID,
    managerSpecifier: VRM_MANAGER_SPECIFIER,
    providerSpecifier: VRM_PROVIDER_SPECIFIER,
    importSpecifier: VRM_IMPORT_SPECIFIER,
    manifest: vrmManifest,
    loadManager: async () => await import('../../model-driver-vrm/src/manager'),
    loadProvider: async () => await import('../../model-driver-vrm/src/provider'),
    loadImport: async () => await import('../../model-driver-vrm/src/import'),
  },
  {
    id: SPINE_DRIVER_ID,
    managerSpecifier: SPINE_MANAGER_SPECIFIER,
    providerSpecifier: SPINE_PROVIDER_SPECIFIER,
    importSpecifier: SPINE_IMPORT_SPECIFIER,
    manifest: spineManifest,
    loadManager: async () => await import('../../model-driver-spine/src/manager'),
    loadProvider: async () => await import('../../model-driver-spine/src/provider'),
    loadImport: async () => await import('../../model-driver-spine/src/import'),
  },
  {
    id: MMD_DRIVER_ID,
    managerSpecifier: MMD_MANAGER_SPECIFIER,
    providerSpecifier: MMD_PROVIDER_SPECIFIER,
    importSpecifier: MMD_IMPORT_SPECIFIER,
    manifest: mmdManifest,
    loadManager: async () => await import('../../model-driver-mmd/src/manager'),
    loadProvider: async () => await import('../../model-driver-mmd/src/provider'),
    loadImport: async () => await import('../../model-driver-mmd/src/import'),
  },
]

const byId = (id: string) => DRIVERS.find(driver => driver.id === id) as DriverRow

// NOTICE: the loader table is one closure for all drivers — the shape the app's own table
// has (`apps/stage-web/src/libs/model-drivers/dev-host.ts`): every kind/specifier pair is
// a static row. `specifiers()` lists them so the in-process host can prove the table
// covers what the manifests resolve to.
const loaderTable: DriverLoaderTable = {
  resolve: (kind, specifier) => {
    for (const driver of DRIVERS) {
      if (kind === ModelDriverEntryKind.PROVIDER && specifier === driver.providerSpecifier)
        return driver.loadProvider
      if (kind === ModelDriverEntryKind.IMPORT && specifier === driver.importSpecifier)
        return driver.loadImport
      // The VRM mount is real: MountHost resolves this row to the driver's own
      // `VRMMount.vue`, the module the production app bundles.
      if (kind === ModelDriverEntryKind.MOUNT && specifier === VRM_MOUNT_SPECIFIER)
        return async () => await import('../../model-driver-vrm/src/mount')
    }
    return undefined
  },
  specifiers: (kind) => {
    if (kind === ModelDriverEntryKind.PROVIDER)
      return DRIVERS.filter(driver => driver.loadProvider).map(driver => driver.providerSpecifier)
    if (kind === ModelDriverEntryKind.IMPORT)
      return DRIVERS.filter(driver => driver.loadImport).map(driver => driver.importSpecifier)
    if (kind === ModelDriverEntryKind.MOUNT)
      return [VRM_MOUNT_SPECIFIER]
    return []
  },
}

/** The three drivers whose entry traffic this file owns (live2d runs in its own suite). */
const CHANNEL_DRIVERS = [VRM_DRIVER_ID, SPINE_DRIVER_ID, MMD_DRIVER_ID]

let platform: PluginPlatform
let hook: ReturnType<typeof createDriversSdkHook>
let host: InProcessHost
let stageWindow: InProcessWindow
let baseUrl = ''

beforeAll(async () => {
  const fixtures = await commands.getFixtures()
  baseUrl = fixtures.baseUrl
  platform = createPlatform({
    store: createStoragePolicyStore(localStorage, STORE_KEY),
    log: quiet,
    byteTimeoutMs: 30_000,
  })
  platform.addSource(createBundledSource('bundled', DRIVERS.map(driver => ({
    manifest: driver.manifest as never,
    load: driver.loadManager,
  }))))
  hook = createDriversSdkHook(quiet)
  await platform.registerSdkHook('model-drivers', hook.hook)
  await platform.start()
  for (const driver of DRIVERS)
    await platform.ensureLoaded(driver.id)

  host = await createInProcessHost({
    table: hook.tableEntries(),
    extraLoaders: loaderTable,
  })
  hook.bind(host.service.registry)
  stageWindow = await host.openWindow('w-drivers')
})

afterAll(async () => {
  await host?.close()
  localStorage.removeItem(STORE_KEY)
})

function record(address: string) {
  return platform.view().find(entry => entry.address === address)
}

describe('four real driver records, one platform', () => {
  it('each shipped manifest hands off under its own id (§8.2 identity, §5.2 statuses)', () => {
    const table = hook.tableEntries()
    for (const driver of DRIVERS) {
      // Manifest, hook law and registry all agree on the identity, byte-for-byte from disk.
      expect(driver.manifest.id).toBe(driver.id)
      expect(driver.manifest.sdkKeys).toContain('model-drivers')

      const entry = record(driver.id)
      expect(entry?.validation.status).toBe('ok')
      expect(entry?.sdkStatuses['model-drivers']).toBe('handed-off')

      expect(table).toContainEqual(expect.objectContaining({ driverId: driver.id, managerSpecifier: driver.managerSpecifier }))
    }
    // The stub driver is added by the in-process host, never by the hook.
    expect(table).toHaveLength(DRIVERS.length)
  })

  it('the registry mirrors every driver declaration, over the real channel', async () => {
    for (const driver of DRIVERS) {
      expect(host.service.registry.isKnown(driver.id)).toBe(true)
      expect(host.service.registry.isEnabled(driver.id)).toBe(true)
      const manifest = host.service.registry.manifestOf(driver.id)
      expect(manifest, driver.id).toBeTruthy()
      expect(manifest?.capabilities.cues.length, `${driver.id} cues`).toBeGreaterThan(0)
      expect(manifest?.capabilities.prompt, `${driver.id} prompt`).toBe(true)
    }
  })

  it('every provider entry comes up and answers list-models (§10.5 into the real managers)', async () => {
    for (const id of CHANNEL_DRIVERS) {
      const started = await stageWindow.adapter.ensureEntry(id)
      expect(started.ok, `${id} ensureEntry`).toBe(true)
      await vi.waitFor(async () => {
        const rows = await host.service.registry.refreshRows(id)
        expect(rows.ok, `${id} refreshRows`).toBe(true)
        if (rows.ok)
          expect(rows.value.filter(row => row.modelDriverId === id)).toEqual([])
      }, { timeout: 30_000 })
    }
  })
})

describe('the production import contract runs for every driver', () => {
  async function importModel(id: string, file: File, expectedName: string) {
    const built = await stageWindow.adapter.importEntry(id)
    expect(built.ok, `${id} importEntry`).toBe(true)
    if (!built.ok)
      throw new Error(built.error.message)
    if (!built.value)
      throw new Error(`${id} ships an import entry; its manifest says so`)

    const probed = await built.value.probe({
      files: [file],
    })
    expect(probed.ok, `${id} probe`).toBe(true)
    if (!probed.ok)
      throw new Error(probed.error.message)
    expect(probed.value.confidence).toBeGreaterThan(0)
    expect(probed.value.parts.length).toBeGreaterThan(0)

    const modelId = stageWindow.adapter.mintModelId()
    const profileId = stageWindow.adapter.mintProfileId()
    // The live2d shape: `confirmImport` rides the probe result — the commit answer
    // belongs to the listing the probe produced, not to the entry.
    const committed = await probed.value.confirmImport({
      selections: [
        { partIndex: 0, modelId, profileId },
      ],
      input: {
        files: [file],
      },
    })
    expect(committed.ok, `${id} commit`).toBe(true)
    if (!committed.ok)
      throw new Error(committed.error.message)
    expect(committed.value.entries[0]?.result.ok).toBe(true)

    // The `models-changed` notify rode the real channel; the row names the driver's OWN
    // reading of the bytes (basename per the import contract), not the test's variables.
    await vi.waitFor(
      () => expect(host.service.registry.getRows(id).map(row => row.modelId)).toContain(modelId),
      { timeout: 20_000 },
    )
    const row = host.service.registry.getRows(id).find(item => item.modelId === modelId)
    expect(row?.name).toBe(expectedName)
    expect(row?.byteSize ?? 0).toBeGreaterThan(50)
  }

  it('vRM: a byte-built VRM 1.0 GLB probes, commits and lists', async () => {
    await importModel(VRM_DRIVER_ID, fileFrom('e2e.vrm', buildVrmGlb(), 'application/octet-stream'), 'e2e')
  })

  it('spine: a zipped 4.1 skeleton and atlas probe, commit and list', async () => {
    await importModel(SPINE_DRIVER_ID, fileFrom('character.zip', await buildSpineArchive(), 'application/zip'), 'character')
  })

  it('mMD: a zipped PMX model and toon bitmap probe, commit and list', async () => {
    await importModel(MMD_DRIVER_ID, fileFrom('model.zip', await buildMmdArchive(), 'application/zip'), 'model')
  })

  it('a cue with no mount is a protocol ANSWER for every driver (NO_TARGET)', async () => {
    for (const id of CHANNEL_DRIVERS) {
      const receipt = await stageWindow.adapter.cues.send({
        cues: [
          { kind: CueKind.CAPTION, text: 'nobody is mounted', utteranceId: `e2e-no-target-${id}` },
        ],
        source: CueSource.HOST,
        override: true,
        target: { modelDriverId: id, surface: RendererMountSurfaceKind.ACTING, purpose: RendererMountPurpose.ACTING },
      })
      expect(receipt.ok, `${id} cue receipt`).toBe(true)
      if (!receipt.ok)
        throw new Error(receipt.error.message)
      const ack = await receipt.value.settled
      expect(ack.ok, `${id} cue ack`).toBe(true)
      if (!ack.ok)
        throw new Error(ack.error.message)
      expect(ack.value.handled).toBe(false)
      expect(ack.value.results[0]?.status === 'rejected' && ack.value.results[0]?.reason).toBe(CueRejection.NO_TARGET)
    }
  })
})

describe('the driver reload key (§8.3, §10.6)', () => {
  it('reload recreates the manager without touching enablement or the stored model', async () => {
    const vrm = byId(VRM_DRIVER_ID)
    const beforeRows = host.service.registry.getRows(vrm.id).map(row => row.modelId)
    expect(beforeRows.length).toBeGreaterThan(0)

    const result = await platform.reload(vrm.id)
    if (typeof result === 'boolean')
      throw new TypeError('reload of a loaded record must answer with a receipt')
    // Bundled bytes are cached: the driver key runs the hot path (no re-download exists).
    expect(result.mode).toBe('hot')
    expect(record(vrm.id)?.state).toBe('loaded')
    expect(record(vrm.id)?.sdkStatuses['model-drivers']).toBe('handed-off')
    expect(host.service.registry.isEnabled(vrm.id)).toBe(true)

    // The recreated manager re-answers over a fresh channel; the rows survive because
    // model bytes belong to the provider window, not the manager (§4.2 storage law).
    await vi.waitFor(async () => {
      const rows = await host.service.registry.refreshRows(vrm.id)
      expect(rows.ok).toBe(true)
      if (rows.ok)
        expect(rows.value.map(row => row.modelId)).toEqual(expect.arrayContaining(beforeRows))
    }, { timeout: 30_000 })

    // And a cue still round-trips on the new manager instance.
    const receipt = await stageWindow.adapter.cues.send({
      cues: [
        { kind: CueKind.CAPTION, text: 'after reload', utteranceId: 'e2e-after-reload' },
      ],
      source: CueSource.HOST,
      override: true,
      target: { modelDriverId: vrm.id, surface: RendererMountSurfaceKind.ACTING, purpose: RendererMountPurpose.ACTING },
    })
    expect(receipt.ok).toBe(true)
    if (!receipt.ok)
      throw new Error(receipt.error.message)
    const ack = await receipt.value.settled
    expect(ack.ok).toBe(true)

    // Human view: the four records as the platform and registry currently hold them.
    await captureState('drivers-platform overview', 'one `model-drivers` hook, four shipped drivers, byte-built models in harness storage', [
      {
        heading: 'Platform records (real manifests, real hand-off)',
        columns: [
          'driver id',
          'manifest sdkKeys',
          'state',
          'model-drivers hook',
        ],
        rows: DRIVERS.map(driver => [
          driver.id,
          (driver.manifest.sdkKeys ?? []).join(', '),
          {
            text: record(driver.id)?.state ?? '?',
            tone: record(driver.id)?.state === 'loaded'
              ? 'good'
              : 'warn',
          },
          { text: record(driver.id)?.sdkStatuses['model-drivers'] ?? '-', tone: 'good' },
        ]),
        note: 'live2d shows loaded because its manifest handed off in THIS file too — its provider/mount session belongs to the live2d golden file (page-global singleton law).',
      },
      {
        heading: 'Registry mirror + stored models (import contract rows)',
        columns: ['driver id', 'mirrored', 'stored rows (name · KB)'],
        rows: DRIVERS.map((driver) => {
          const rows = host.service.registry.getRows(driver.id)
          return [
            driver.id,
            {
              text: host.service.registry.isEnabled(driver.id)
                ? 'yes'
                : 'no',
              tone: 'good',
            },
            rows.length
              ? rows.map(row => `${row.name ?? row.modelId} · ${Math.max(1, Math.round((row.byteSize ?? 0) / 1024))} KB`).join(', ')
              : '— (entry traffic lives in the live2d file)',
          ]
        }),
        note: 'VRM/Spine/MMD archives were built from bytes at test time (glTF+VRMC_vrm, spine atlas zip, PMX zip) and committed through the production probe→confirm contract. After this shot, the mount test commits and RENDERS the app preset AvatarSample_B.vrm — a real 27 MB VRoid export — through the shipped MountHost.',
      },
    ])
  })
})

describe('the VRM driver mounts and renders (sibling of the live2d golden)', () => {
  let vrmModelId = ''
  let vrmProfileId = ''
  let app: ReturnType<typeof createApp> | undefined
  let element: HTMLElement | undefined

  afterAll(() => {
    app?.unmount()
    element?.remove()
  })

  it('the byte-built renderable glb parses inside the driver view itself', async () => {
    const { VRMView } = await import('../../model-driver-vrm/src/vrm/view')
    const el = document.createElement('div')
    el.style.cssText = 'position: fixed; width: 480px; height: 640px; left: 0; top: 0;'
    document.body.append(el)
    const view = new VRMView(el)
    const loaded = await view.load(buildRenderableVrmGlb())
    view.dispose()
    el.remove()
    expect(`${loaded.ok}:${loaded.message ?? ''}`).toBe('true:')
  })

  it('the app preset VRM — a REAL VRoid export — renders through the shipped MountHost', async () => {
    // `AvatarSample_B.vrm`, the model `preset-vrm-2` ships to every user (onboarding
    // vessel B): real rig, real textures, 27 MB. The bytes arrive from the fixture
    // server (same asset-copy-or-download law as the live2d golden), commit through the
    // production probe→confirm contract, and paint through the driver's own mount.
    const response = await fetch(`${baseUrl}/vrm/AvatarSample_B.vrm`)
    expect(response.ok).toBe(true)
    const file = fileFrom('AvatarSample_B.vrm', new Uint8Array(await response.arrayBuffer()), 'application/octet-stream')
    const built = await stageWindow.adapter.importEntry(VRM_DRIVER_ID)
    expect(built.ok).toBe(true)
    if (!built.ok || !built.value)
      throw new Error('the VRM driver ships an import entry')
    const probed = await built.value.probe({
      files: [file],
    })
    expect(probed.ok).toBe(true)
    if (!probed.ok)
      throw new Error(probed.error.message)

    vrmModelId = stageWindow.adapter.mintModelId()
    vrmProfileId = stageWindow.adapter.mintProfileId()
    const committed = await probed.value.confirmImport({
      selections: [
        { partIndex: 0, modelId: vrmModelId, profileId: vrmProfileId },
      ],
      input: {
        files: [file],
      },
    })
    expect(committed.ok).toBe(true)
    await vi.waitFor(
      () => expect(host.service.registry.getRows(VRM_DRIVER_ID).map(row => row.modelId)).toContain(vrmModelId),
      { timeout: 30_000 },
    )

    element = document.createElement('div')
    element.style.cssText = 'position: fixed; left: 0; top: 0; width: 480px; height: 640px;'
    document.body.append(element)
    const states: RendererMountReadinessState[] = []
    // Surface the driver's own failure payloads in the assertion text: a rejected parse
    // answers with a ContractFailure, and the message is what tells us why.
    const mountErrors: unknown[] = []
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: 'en',
      messages: { en: {} },
    })
    app = createApp(() => h(MountHost, {
      adapter: stageWindow.adapter,
      driverId: VRM_DRIVER_ID,
      surface: RendererMountSurfaceKind.ACTING,
      purpose: RendererMountPurpose.ACTING,
      model: { modelId: vrmModelId, profileId: vrmProfileId },
      onStateChange: (state: RendererMountReadinessState) => states.push(state),
      onError: (failure: { message?: string }) => {
        mountErrors.push(failure?.message ?? String(failure))
      },
    }))
    app.use(i18n)
    app.mount(element)

    // The SAME readiness ladder the live2d golden asserts — driven by the driver's own
    // mount module, resolved through the loader table like the app's dev-host table.
    // Budget: measured ~1.4s warm (SwiftShader included); 30s is cold-run headroom only.
    await vi.waitFor(() => expect(`${states.join(',')} :: ${mountErrors.join('; ')}`).toContain('model-loaded'), { timeout: 30_000 })
    expect(states).toContain(Readiness.READY_FOR_MODEL)
    expect(states).not.toContain(Readiness.MOUNT_ERROR)
    expect(states).not.toContain(Readiness.MODEL_ERROR)

    const canvas = element.querySelector('canvas')
    expect(canvas).toBeTruthy()
    expect(canvas?.width ?? 0).toBeGreaterThan(0)
    // Poll the buffer across frames: the driver's rAF loop paints after `model-loaded`
    // lands, and one sample can race the first draw. The counters are in the assertion
    // text so a failure says WHAT the canvas holds (opaque? white? empty?).
    const off = document.createElement('canvas')
    await vi.waitFor(() => {
      const canvasNow = element!.querySelector('canvas')!
      off.width = canvasNow.width
      off.height = canvasNow.height
      const ctx = off.getContext('2d')!
      ctx.drawImage(canvasNow, 0, 0)
      const { data } = ctx.getImageData(0, 0, off.width, off.height)
      let colored = 0
      let opaque = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 8) {
          opaque++
          if (data[i] <= 245 || data[i + 1] <= 245 || data[i + 2] <= 245)
            colored++
        }
      }
      const total = data.length / 4
      expect(colored, `opaque pixels: ${opaque}/${total}`).toBeGreaterThan(total * 0.001)
    }, { timeout: 15_000 })
    await page.screenshot({ element, path: 'artifacts/drivers-vrm-rendered.png' })
  })
})
