/**
 * The web boot host: the real driver service and this window's adapter, in one browser window (redesign v27).
 *
 * Web has no Electron main, so unlike desktop — where the service lives in main and every renderer talks to it
 * over eventa — the web composition runs the service and one adapter in the same window and wires them with a
 * loopback client. That wiring mirrors `stage-renderer-sdk/src/host/testing/in-process.ts` (the harness the
 * handover lane proved end-to-end), with the three dev-shaped shortcuts removed:
 *
 *  - the storage port is the app's unstorage `local:` mount (durable; models survive a reload), not the
 *    harness's memory port;
 *  - the service keeps its **default scheduler** — `service.ts` already defaults to window timers, so the
 *    manual clock + ticker the dev pages needed exists only because the harness injects a fake one;
 *  - the stub driver is not registered at all (§4.8: it is a fixture, never ship code).
 *
 * §7.4 lands on web exactly as on desktop: every driver is plugin-sourced, so the platform is the only
 * enablement truth. The loopback client mediates `setEnabled` through `platform.enable/disable` (the twin of
 * main's mediation wrapper), and after `service.start()` the hook `reconcile`s derived flags against
 * `policy.isAllowed` so a stale `model-drivers.host-state` can never outvote an explicit disable.
 */
import type {
  ContractResult,
  CueAck,
  DriverLoaderTable,
  HostClient,
  ModelDriverAdapter,
  ModelDriverEntryRequest,
  ModelDriverId,
  ModelPromptPublication,
} from '@proj-airi/stage-renderer-sdk'
import type { HostPromptService, ModelDriverHostPush } from '@proj-airi/stage-renderer-sdk/host'

import type { ServedPluginLane } from '../plugin-host'

import { ContractFailureCode, createModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import {
  createConsoleLogger,
  createHostPromptService,
  createModelDriverHostService,
} from '@proj-airi/stage-renderer-sdk/host'
import { storage } from '@proj-airi/stage-ui/database/storage'

import { startWebPlatformHost } from '../platform-host'
import { createRendererHostStorage } from './storage'

// First-party runtime bundles resolve their entries as absolute module URLs. There is no
// build-time specifier→import table in this window: an unknown specifier is refused by the adapter.
const driverLoaders: DriverLoaderTable = {
  resolve: () => undefined,
  specifiers: () => [],
}

/**
 * The host's own persisted snapshot — desktop's `{userData}/model-drivers/state.json` counterpart.
 * It lives under the host root so backup and purge carry it with the records it mirrors, and a corrupt
 * value degrades to "default state", never a broken boot (the same law as the desktop file store).
 */
const HOST_STATE_KEY = 'model-drivers.host-state'

let starting: Promise<WebModelDriverHost | undefined> | undefined

export interface WebModelDriverHost {
  adapter: ModelDriverAdapter
  prompts: HostPromptService
  /** Release this window: drop its mounts, settle what it left waiting, free the loopback. */
  close: () => Promise<void>
}

/**
 * Start the web host, once: compose the service over the loopback, start + reconcile against platform
 * policy, then bind this window's adapter. Never fatal — a window that cannot host driver code must still
 * render everything else, so a failure logs and resolves `undefined` (the desktop bootstrap rule).
 */
export function startWebModelDriverHost(lane: ServedPluginLane): Promise<WebModelDriverHost | undefined> {
  starting ??= (async () => {
    const logger = createConsoleLogger()
    const hostStorage = createRendererHostStorage(storage)
    const windowId = `web-${Date.now().toString(36)}`

    // The loopback: one handler set per pushed message kind. Pushes fan out on a microtask, so an inline
    // push never re-enters the service mid-call (the harness reason holds for the real service too).
    const settlements = new Set<(settlement: { nonce: number, result: ContractResult<CueAck> }) => void>()
    const entryRequests = new Set<(request: ModelDriverEntryRequest) => void>()
    const managerMessages = new Set<(payload: { driverId: ModelDriverId, message: unknown }) => void>()
    const promptResolutions = new Set<(payload: { driverId: ModelDriverId, publication: ModelPromptPublication }) => void>()

    const deliver = (push: ModelDriverHostPush) => {
      queueMicrotask(() => {
        switch (push.kind) {
          case 'cue-settled':
            for (const handler of [...settlements])
              handler({ nonce: push.nonce, result: push.result })
            return
          case 'open-entry':
            for (const handler of [...entryRequests]) {
              handler({
                requestId: push.requestId,
                driverId: push.driverId,
                specifier: push.specifier,
                ...(push.surface !== undefined
                  ? { surface: push.surface }
                  : {}),
                ...(push.purpose !== undefined
                  ? { purpose: push.purpose }
                  : {}),
              })
            }
            return
          case 'prompt-resolution':
            for (const handler of [...promptResolutions])
              handler({ driverId: push.driverId, publication: push.publication })
            return
          case 'manager-message':
            for (const handler of [...managerMessages])
              handler({ driverId: push.driverId, message: push.message })
        }
      })
    }

    const service = createModelDriverHostService({
      // One-shot table at boot (§7.1); contributions after it move the live registry through the bound hook.
      table: lane.drivers.tableEntries(),
      logger,
      // NOTICE: a cold dynamic import of a driver module in the browser — dev-server transform included — can
      // pass the service's ten-second default; this is entry *resolution*, not page blocking.
      entryTimeoutMs: 30_000,
      state: {
        read: async () => {
          const raw = await hostStorage.port.get<{ version?: unknown }>(HOST_STATE_KEY)
          return raw && typeof raw === 'object' && raw.version === 1
            ? (raw as never)
            : undefined
        },
        write: async snapshot => hostStorage.port.set(HOST_STATE_KEY, snapshot),
      },
      transport: {
        push(target, message) {
          // `false` is what the service treats as a dead window; this host has exactly one, this window.
          if (target !== windowId)
            return false
          deliver(message)
          return true
        },
      },
      windows: {
        liveWindows: () => [windowId],
        // The browser has no background window to start; the harness answer, for a shipping reason.
        ensureBackgroundWindow: async () => null,
        backgroundStarted: () => false,
        closeBackgroundWindow: async () => {},
      },
      // No scheduler: the service default IS window.setInterval/setTimeout (service.ts) — the dev pages'
      // manual clock + ticker existed only because the harness replaces it.
    })

    // Bind after the platform started: contributions were buffered during boot, and from here on every
    // toggle, reload and withdrawal moves the live registry through the unchanged §7.4 hook.
    lane.drivers.bind(service.registry)
    await service.start()
    // Hydration order (desktop twin): state read first, then derived flags FOLLOW the platform.
    // `isAllowed`, not the `enabled` list — a default-enabled bundled record is never named there.
    await lane.drivers.reconcile((address) => {
      const record = lane.platform.view().find(entry => entry.address === address)
      return !!record && lane.platform.policy.isAllowed(address, record.category)
    })

    const subscribe = <T>(set: Set<T>, handler: T) => {
      set.add(handler)
      return () => {
        set.delete(handler)
      }
    }

    const drivers = lane.drivers
    const client: HostClient = {
      identify: async () => ({ windowId }),
      registerMount: request => service.registerMount(windowId, request),
      unregisterMount: request => service.unregisterMount(windowId, request.mountId),
      reportReadiness: request => service.reportReadiness(windowId, request),
      withdrawCues: request => service.withdraw(request),
      resolveEntrypoint: request => service.resolveEntrypoint(request),
      hostState: async () => service.snapshot(),
      pullRows: request => service.pullRows(request),
      // §7.4, one level below main's wrapper: a plugin-sourced driver's flag is written by the platform's
      // verdict (delivered back through the hook), never directly. First-party ids pass through untouched.
      setEnabled: async (request) => {
        if (!drivers.isSourced(request.driverId))
          return service.setEnabled(request)
        const address = drivers.addressOf(request.driverId)
        if (!address)
          return service.setEnabled(request)
        if (request.enabled)
          await lane.platform.enable(address)
        else
          await lane.platform.disable(address)
        if (service.registry.isEnabled(request.driverId) !== request.enabled) {
          return {
            ok: false,
            error: {
              code: ContractFailureCode.DRIVER_UNAVAILABLE,
              message: `platform enablement for \`${request.driverId}\` did not settle on \`${String(request.enabled)}\``,
            },
          }
        }
        return { ok: true, value: undefined }
      },
      submitCue: request => service.submitCue(windowId, request.envelope, request.options),
      sendManagerMessage: payload => service.managerMessage(windowId, payload),
      sendEntryResult: payload => service.entryResult(windowId, payload),
      deliverPromptResolution: payload => service.deliverPromptResolution(windowId, payload),
      onCueSettled: handler => subscribe(settlements, handler),
      onOpenEntry: handler => subscribe(entryRequests, handler),
      onManagerMessage: handler => subscribe(managerMessages, handler),
      onPromptResolution: handler => subscribe(promptResolutions, handler),
    }

    const sdkLookup = await startWebPlatformHost()
      .then(platform => ({ lookupSdk: platform.lookupSdk }))
      .catch(() => undefined)

    const adapter = await createModelDriverAdapter({
      client,
      storage: hostStorage.port,
      prompts: hostStorage.prompts,
      loaders: driverLoaders,
      sdkLookup,
      logger,
    })

    // The prompt service shares the adapter's store instance: a bind-time reconciliation writes the store,
    // and an arbitration is handed back to the driver through this window's adapter (§5.4, D26).
    const prompts = createHostPromptService({
      store: hostStorage.prompts,
      resolution: {
        deliver: (driverId, publication) => {
          void adapter.deliverPromptResolution(driverId, publication)
        },
      },
    })

    logger.info('model-drivers', 'web boot host started', { drivers: drivers.contributions().length })
    return {
      adapter,
      prompts,
      async close() {
        adapter.dispose()
        await service.windowClosed(windowId)
        await service.shutdown()
      },
    }
  })().catch((error: unknown) => {
    console.error('[model-drivers] Failed to start the web host:', error)
    return undefined
  })

  return starting
}
