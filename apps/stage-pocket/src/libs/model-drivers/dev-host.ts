import type { BundledPluginEntry, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
/**
 * The browser-window dev driver host (redesign v24) — the Pocket twin of `apps/stage-web/src/libs/model-drivers/dev-host.ts`.
 *
 * NOTICE: apps cannot import each other's source, so this composition is intentionally duplicated; the two
 * files must evolve together (same platform→hook→fixture order, same dev-scope limits: in-memory driver
 * storage and a ticker-driven harness clock — see the web copy's header for the full rationale, anchored on the
 * proven `packages/handover-e2e` browser pilot).
 */
import type { DriverLoaderTable, ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import type { InProcessHost, InProcessWindow } from '@proj-airi/stage-renderer-sdk/testing'

import live2dManifest from '@proj-airi/model-driver-live2d/airi_plugin_manifest.json'
import mmdManifest from '@proj-airi/model-driver-mmd/airi_plugin_manifest.json'
import spineManifest from '@proj-airi/model-driver-spine/airi_plugin_manifest.json'
import vrmManifest from '@proj-airi/model-driver-vrm/airi_plugin_manifest.json'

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
import { createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'
import { createDriversSdkHook } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'

/** Pocket keeps its own namespace; same-origin installs still get separate platforms. */
const PLATFORM_STORE_KEY = 'airi:pocket-dev:model-drivers:v1'

const log = {
  debug: (message: string, fields?: Record<string, unknown>) => console.info(`[dev-driver-host] ${message}`, fields ?? ''),
  info: (message: string, fields?: Record<string, unknown>) => console.info(`[dev-driver-host] ${message}`, fields ?? ''),
  warn: (message: string, fields?: Record<string, unknown>) => console.warn(`[dev-driver-host] ${message}`, fields ?? ''),
  error: (message: string, fields?: Record<string, unknown>) => console.error(`[dev-driver-host] ${message}`, fields ?? ''),
}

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
    if (kind === ModelDriverEntryKind.PROVIDER) {
      return [
        LIVE2D_PROVIDER_SPECIFIER,
        VRM_PROVIDER_SPECIFIER,
        MMD_PROVIDER_SPECIFIER,
        SPINE_PROVIDER_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.MOUNT) {
      return [
        LIVE2D_MOUNT_SPECIFIER,
        VRM_MOUNT_SPECIFIER,
        MMD_MOUNT_SPECIFIER,
        SPINE_MOUNT_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.PANELS) {
      return [
        LIVE2D_PANELS_SPECIFIER,
        VRM_PANELS_SPECIFIER,
        MMD_PANELS_SPECIFIER,
        SPINE_PANELS_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.PICKER) {
      return [
        LIVE2D_PICKER_SPECIFIER,
        VRM_PICKER_SPECIFIER,
        MMD_PICKER_SPECIFIER,
        SPINE_PICKER_SPECIFIER,
      ]
    }
    if (kind === ModelDriverEntryKind.IMPORT) {
      return [
        LIVE2D_IMPORT_SPECIFIER,
        VRM_IMPORT_SPECIFIER,
        MMD_IMPORT_SPECIFIER,
        SPINE_IMPORT_SPECIFIER,
      ]
    }
    return []
  },
}

export interface DevDriverHost {
  adapter: ModelDriverAdapter
  missingDrivers: string[]
  close: () => Promise<void>
}

export const DEV_DRIVER_IDS = [
  LIVE2D_DRIVER_ID,
  VRM_DRIVER_ID,
  MMD_DRIVER_ID,
  SPINE_DRIVER_ID,
]

let starting: Promise<DevDriverHost | undefined> | undefined

export function startDevDriverHost(): Promise<DevDriverHost | undefined> {
  starting ??= (async (): Promise<DevDriverHost | undefined> => {
    const bundled: BundledPluginEntry[] = [
      {
        manifest: live2dManifest as BundledPluginEntry['manifest'],
        load: async () => await import('@proj-airi/model-driver-live2d/manager'),
      },
      {
        manifest: vrmManifest as BundledPluginEntry['manifest'],
        load: async () => await import('@proj-airi/model-driver-vrm/manager'),
      },
      {
        manifest: mmdManifest as BundledPluginEntry['manifest'],
        load: async () => await import('@proj-airi/model-driver-mmd/manager'),
      },
      {
        manifest: spineManifest as BundledPluginEntry['manifest'],
        load: async () => await import('@proj-airi/model-driver-spine/manager'),
      },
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
        log.warn(`driver ${id} did not land`, {
          error: String(err),
        })
        missingDrivers.push(id)
      }
    }

    const host: InProcessHost = await createInProcessHost({
      table: hook.tableEntries(),
      extraLoaders: driverLoaders,
      entryTimeoutMs: 30_000,
    })
    hook.bind(host.service.registry)

    const win: InProcessWindow = await host.openWindow(`pocket-dev-${Date.now().toString(36)}`)

    // NOTICE: same clock caveat as the web twin — the harness scheduler is manual; real timers drive it.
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
