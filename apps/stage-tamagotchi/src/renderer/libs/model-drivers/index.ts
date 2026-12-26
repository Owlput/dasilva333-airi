import type { HostWindowKind, ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
/**
 * The renderer half of the model-driver host (§4.1, §4.7).
 *
 * Everything here is per window: an adapter that holds this window's identity, the driver entries running in it,
 * and its storage. The registry, the broker and the mount descriptors are in main; a renderer reaches them
 * through the typed IPC in `shared/model-drivers-eventa.ts` and decides nothing about them.
 *
 * The adapter itself is **not** app code: it lives in `@proj-airi/stage-renderer-sdk` beside the contract it
 * implements, because it has no transport of its own and no storage of its own — this file hands it a client
 * (`eventa-client.ts`), the window's storage primitives (`storage.ts`) and the specifiers this build ships. See
 * P1-D24 and P1-D25.
 *
 * `bootstrapModelDriverAdapter()` is called from the shared renderer entry, not only from the background window.
 * Any window running the app entry can serve a driver entry — a manager prefers a live renderer over starting a
 * new one (§4.3) — and the background window is only the fallback when no such window exists.
 */
import type { HostPromptService } from '@proj-airi/stage-renderer-sdk/host'

import { defineInvoke } from '@moeru/eventa'
import { getElectronEventaContext } from '@proj-airi/electron-vueuse'
import { createModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import { createHostPromptService } from '@proj-airi/stage-renderer-sdk/host'
import { storage } from '@proj-airi/stage-ui/database/storage'
import { readActiveCardDriverId } from '@proj-airi/stage-ui/libs/model-drivers/startup-driver'

import { modelDriverPrepareStartupInvokeEventa } from '../../../shared/model-drivers-eventa'
import { startRendererPlatformHost } from '../platform-host'
import { createEventaHostClient } from './eventa-client'
import { driverLoaders } from './loaders'
import { createRendererHostStorage } from './storage'

export * from './eventa-client'
export * from './loaders'
export * from './preload'
export * from './storage'

export type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'

let adapter: ModelDriverAdapter | undefined
let prompts: HostPromptService | undefined
let starting: Promise<ModelDriverAdapter | undefined> | undefined

/**
 * Start this window's adapter, once.
 *
 * Idempotent, and tolerant of a window with no eventa context: that is the Web/Pocket case, where the host is
 * in-process and there is nothing to adapt to (Phase 2 wires that host). A failure is logged and reported as
 * "no adapter" rather than thrown, because a window that cannot host driver code must still render everything
 * else.
 */
export function bootstrapModelDriverAdapter(options?: { windowKind?: HostWindowKind }): Promise<ModelDriverAdapter | undefined> {
  starting ??= (async () => {
    const context = getElectronEventaContext()
    if (!context) {
      console.warn('[model-drivers] No eventa context in this window; the adapter was not started')
      return undefined
    }

    // Let main await the active card's driver plugin before this window exposes
    // an adapter; the other allowed driver records keep loading in the background.
    const startupDriverId = await readActiveCardDriverId().catch((error) => {
      console.warn('[model-drivers] Could not read the active card driver before startup:', error)
      return undefined
    })
    try {
      const prepared = await defineInvoke(context, modelDriverPrepareStartupInvokeEventa)({ driverId: startupDriverId })
      if (!prepared.ok)
        console.warn('[model-drivers] Main could not prepare the startup driver:', prepared.error.message)
    }
    catch (error) {
      console.warn('[model-drivers] Could not ask main to prepare the startup driver:', error)
    }

    // The one place the app's database is wired in: the adapter takes the window's primitives and composes the
    // driver namespaces itself, so it can run against a map in a test and against IndexedDB here (§4.6).
    const hostStorage = createRendererHostStorage(storage)
    const platform = await startRendererPlatformHost().catch(() => null)

    adapter = await createModelDriverAdapter({
      client: createEventaHostClient(context),
      storage: hostStorage.port,
      prompts: hostStorage.prompts,
      sdkLookup: platform ? { lookupSdk: platform.lookupSdk } : undefined,
      // What this build can run, which is app policy rather than contract policy: the stub exists in a
      // development build only (§4.8).
      loaders: driverLoaders,
      ...(options?.windowKind
        ? { windowKind: options.windowKind }
        : {}),
    })

    // The prompt service reconciles a card snapshot with the store at activation
    // and returns arbitration through this window's adapter (§5.4, D26). Build it
    // here so it shares the store instance the adapter publishes to.
    const windowAdapter = adapter
    prompts = createHostPromptService({
      store: hostStorage.prompts,
      resolution: {
        deliver: (driverId, publication) => {
          void windowAdapter.deliverPromptResolution(driverId, publication)
        },
      },
    })

    return adapter
  })().catch((error) => {
    console.error('[model-drivers] Failed to start the renderer adapter:', error)
    return undefined
  })

  return starting
}

/** The adapter, once `bootstrapModelDriverAdapter` has resolved. */
export function modelDriverAdapter(): ModelDriverAdapter | undefined {
  return adapter
}

/** The window's prompt service, once the adapter has started. */
export function modelDriverPrompts(): HostPromptService | undefined {
  return prompts
}
