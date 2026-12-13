/**
 * The browser-window dev driver host (redesign v24).
 *
 * Web has no Electron main, so it has no driver host at boot — and the devtools routes need one. This file
 * composes it **inside a single page, dev-only**, from parts the SDK already exports, in exactly the order
 * `packages/handover-e2e`'s browser pilot proved end-to-end (real manifests, real managers, real provider
 * entries, a real mount rendering into a real WebGL context):
 *
 *   plugin platform (bundled records for the four drivers) → `model-drivers` sdk hook → table entries
 *   → `createInProcessHost` (the real service + the real adapter, no Electron) → open a window → adapter.
 *
 * NOTICE two deliberate limits, both dev-shaped:
 *  - the in-process storage is a memory port, so imported models live until the page reloads;
 *  - the harness clock is manual, so this module ticks it with real timers (the `advance` loop below).
 * Neither touches the contract; a Phase 8 production host replaces this file, not the pages.
 *
 * Boot is deliberately untouched: `provideModelDriverHost` is NOT called here, so the app-wide stage still
 * follows its own rules, and only routes that import this module can host driver code.
 */
import type { DriverLoaderTable, ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import type { InProcessHost, InProcessWindow } from '@proj-airi/stage-renderer-sdk/testing'
import type { BundledPluginEntry, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'
import {
  LIVE2D_DRIVER_ID,
  LIVE2D_IMPORT_SPECIFIER,
  LIVE2D_MOUNT_SPECIFIER,
  LIVE2D_PANELS_SPECIFIER,
  LIVE2D_PICKER_SPECIFIER,
  LIVE2D_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-live2d'
import {
  MMD_DRIVER_ID,
  MMD_IMPORT_SPECIFIER,
  MMD_MOUNT_SPECIFIER,
  MMD_PANELS_SPECIFIER,
  MMD_PICKER_SPECIFIER,
  MMD_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-mmd'
import {
  SPINE_DRIVER_ID,
  SPINE_IMPORT_SPECIFIER,
  SPINE_MOUNT_SPECIFIER,
  SPINE_PANELS_SPECIFIER,
  SPINE_PICKER_SPECIFIER,
  SPINE_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-spine'
import {
  VRM_DRIVER_ID,
  VRM_IMPORT_SPECIFIER,
  VRM_MOUNT_SPECIFIER,
  VRM_PANELS_SPECIFIER,
  VRM_PICKER_SPECIFIER,
  VRM_PROVIDER_SPECIFIER,
} from '@proj-airi/model-driver-vrm'
import live2dManifest from '@proj-airi/model-driver-live2d/airi_plugin_manifest.json'
import mmdManifest from '@proj-airi/model-driver-mmd/airi_plugin_manifest.json'
import spineManifest from '@proj-airi/model-driver-spine/airi_plugin_manifest.json'
import vrmManifest from '@proj-airi/model-driver-vrm/airi_plugin_manifest.json'
import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'

/** Its own policy key: the desktop boot platform, if one ever shares an origin, is a different platform. */
const PLATFORM_STORE_KEY = 'airi:web-dev:model-drivers:v1'

const log = {
  debug: (message: string, fields?: Record<string, unknown>) => console.debug(`[dev-driver-host] ${message}`, fields ?? ''),
  info: (message: string, fields?: Record<string, unknown>) => console.info(`[dev-driver-host] ${message}`, fields ?? ''),
  warn: (message: string, fields?: Record<string, unknown>) => console.warn(`[dev-driver-host] ${message}`, fields ?? ''),
  error: (message: string, fields?: Record<string, unknown>) => console.error(`[dev-driver-host] ${message}`, fields ?? ''),
}

/**
 * The loader table for this window (§4.7): the same specifier→module pairs the desktop renderer's table maps,
 * written against the driver packages' own published specifiers — no app-local constant table to drift.
 */
const driverLoaders: DriverLoaderTable = {
  resolve: (kind, specifier) => {
    if (kind === ModelDriverEntryKind.PROVIDER) {
      if (specifier === LIVE2D_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/provider')
      if (specifier === VRM_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/provider')
      if (specifier === MMD_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/provider')
      if (specifier === SPINE_PROVIDER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/provider')
    }
    if (kind === ModelDriverEntryKind.MOUNT) {
      if (specifier === LIVE2D_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/mount')
      if (specifier === VRM_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/mount')
      if (specifier === MMD_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/mount')
      if (specifier === SPINE_MOUNT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/mount')
    }
    if (kind === ModelDriverEntryKind.PANELS) {
      if (specifier === LIVE2D_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/panels')
      if (specifier === VRM_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/panels')
      if (specifier === MMD_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/panels')
      if (specifier === SPINE_PANELS_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/panels')
    }
    if (kind === ModelDriverEntryKind.PICKER) {
      if (specifier === LIVE2D_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/picker')
      if (specifier === VRM_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/picker')
      if (specifier === MMD_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/picker')
      if (specifier === SPINE_PICKER_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/picker')
    }
    if (kind === ModelDriverEntryKind.IMPORT) {
      if (specifier === LIVE2D_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-live2d/import')
      if (specifier === VRM_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-vrm/import')
      if (specifier === MMD_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-mmd/import')
      if (specifier === SPINE_IMPORT_SPECIFIER)
        return async () => await import('@proj-airi/model-driver-spine/import')
    }
    return undefined
  },
  specifiers: (kind) => {
    if (kind === ModelDriverEntryKind.PROVIDER)
      return [LIVE2D_PROVIDER_SPECIFIER, VRM_PROVIDER_SPECIFIER, MMD_PROVIDER_SPECIFIER, SPINE_PROVIDER_SPECIFIER]
    if (kind === ModelDriverEntryKind.MOUNT)
      return [LIVE2D_MOUNT_SPECIFIER, VRM_MOUNT_SPECIFIER, MMD_MOUNT_SPECIFIER, SPINE_MOUNT_SPECIFIER]
    if (kind === ModelDriverEntryKind.PANELS)
      return [LIVE2D_PANELS_SPECIFIER, VRM_PANELS_SPECIFIER, MMD_PANELS_SPECIFIER, SPINE_PANELS_SPECIFIER]
    if (kind === ModelDriverEntryKind.PICKER)
      return [LIVE2D_PICKER_SPECIFIER, VRM_PICKER_SPECIFIER, MMD_PICKER_SPECIFIER, SPINE_PICKER_SPECIFIER]
    if (kind === ModelDriverEntryKind.IMPORT)
      return [LIVE2D_IMPORT_SPECIFIER, VRM_IMPORT_SPECIFIER, MMD_IMPORT_SPECIFIER, SPINE_IMPORT_SPECIFIER]
    return []
  },
}

/** What a dev route gets from the host: an adapter to mount with, and a way to take it all down. */
export interface DevDriverHost {
  adapter: ModelDriverAdapter
  /** The plugin ids that did not land (`ensureLoaded` answered null or threw); the page shows them. */
  missingDrivers: string[]
  close: () => Promise<void>
}

export const DEV_DRIVER_IDS = [LIVE2D_DRIVER_ID, VRM_DRIVER_ID, MMD_DRIVER_ID, SPINE_DRIVER_ID]

let starting: Promise<DevDriverHost | undefined> | undefined

/**
 * Start the window's dev host, once. Idempotent like the desktop bootstrap: a failure resolves `undefined`
 * rather than throwing, so a route can render "this build cannot host drivers" instead of an error page.
 */
export function startDevDriverHost(): Promise<DevDriverHost | undefined> {
  starting ??= (async (): Promise<DevDriverHost | undefined> => {
    const bundled: BundledPluginEntry[] = [
      // The manifests are the ship records, imported from each package (single source of truth, §8.2); the
      // manager modules are DOM-free by `assert-main-dom-free`, which is what makes them legal here.
      { manifest: live2dManifest as BundledPluginEntry['manifest'], load: async () => await import('@proj-airi/model-driver-live2d/manager') },
      { manifest: vrmManifest as BundledPluginEntry['manifest'], load: async () => await import('@proj-airi/model-driver-vrm/manager') },
      { manifest: mmdManifest as BundledPluginEntry['manifest'], load: async () => await import('@proj-airi/model-driver-mmd/manager') },
      { manifest: spineManifest as BundledPluginEntry['manifest'], load: async () => await import('@proj-airi/model-driver-spine/manager') },
    ]

    const platform: PluginPlatform = createPlatform({
      store: createStoragePolicyStore(localStorage, PLATFORM_STORE_KEY),
      log,
      byteTimeoutMs: 30_000,
    })
    platform.addSource(createBundledSource('bundled', bundled))
    const hook = createDriversSdkHook(log)
    platform.registerSdkHook('model-drivers', hook.hook)
    await platform.start()

    const missingDrivers: string[] = []
    for (const id of DEV_DRIVER_IDS) {
      try {
        if (await platform.ensureLoaded(id) === null)
          missingDrivers.push(id)
      }
      catch (err) {
        log.warn(`driver ${id} did not land`, { error: String(err) })
        missingDrivers.push(id)
      }
    }

    const host: InProcessHost = await createInProcessHost({
      table: hook.tableEntries(),
      extraLoaders: driverLoaders,
      entryTimeoutMs: 30_000,
    })
    hook.bind(host.service.registry)

    const win: InProcessWindow = await host.openWindow(`web-dev-${Date.now().toString(36)}`)

    // NOTICE: the harness clock only moves when advanced, and the service schedules real work on it (persist
    // debounces, cue deadlines). This ticker is the difference between a live host and a stalled one; a
    // production web host (Phase 8) hands the service window timers directly.
    const tick = window.setInterval(() => void host.scheduler.advance(500), 250)

    return {
      adapter: win.adapter,
      missingDrivers,
      async close() {
        window.clearInterval(tick)
        await win.close()
        await host.close()
      },
    }
  })().catch((error) => {
    console.error('[dev-driver-host] failed to start:', error)
    return undefined
  })

  return starting
}
