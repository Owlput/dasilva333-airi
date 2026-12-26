import type { ModelDriverAdapter } from '@proj-airi/stage-renderer-sdk'
import type { InProcessHost, InProcessWindow } from '@proj-airi/stage-renderer-sdk/testing'

import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { createDriversSdkHook, resolveRuntimeDriverModuleSpecifier } from '@proj-airi/stage-renderer-sdk/host'
import { createInProcessHost } from '@proj-airi/stage-renderer-sdk/testing'

import { createBundledRuntimePluginSource } from '../runtime-plugin-source'

/** Pocket keeps its own namespace; same-origin installs still get separate platforms. */
const PLATFORM_STORE_KEY = 'airi:pocket-dev:model-drivers:v1'

const log = {
  debug: (message: string, fields?: Record<string, unknown>) => console.info(`[dev-driver-host] ${message}`, fields ?? ''),
  info: (message: string, fields?: Record<string, unknown>) => console.info(`[dev-driver-host] ${message}`, fields ?? ''),
  warn: (message: string, fields?: Record<string, unknown>) => console.warn(`[dev-driver-host] ${message}`, fields ?? ''),
  error: (message: string, fields?: Record<string, unknown>) => console.error(`[dev-driver-host] ${message}`, fields ?? ''),
}

export interface DevDriverHost {
  adapter: ModelDriverAdapter
  missingDrivers: string[]
  close: () => Promise<void>
}

let starting: Promise<DevDriverHost | undefined> | undefined

export function startDevDriverHost(): Promise<DevDriverHost | undefined> {
  starting ??= (async (): Promise<DevDriverHost | undefined> => {
    const platform = createPlatform({
      store: createStoragePolicyStore(localStorage, PLATFORM_STORE_KEY),
      log,
      byteTimeoutMs: 30_000,
    })
    platform.addSource(createBundledRuntimePluginSource())

    const hook = createDriversSdkHook(log, {
      resolveEntrypointSpecifier: ({ driverId, specifier }) => {
        const record = platform.view().find(entry => entry.address === driverId)
        return record?.entryUrl ? resolveRuntimeDriverModuleSpecifier(record.entryUrl, specifier) : undefined
      },
    })
    await platform.registerSdkHook('model-drivers', hook.hook)
    await platform.start()

    const missingDrivers = await platform.ensureSdk('model-drivers')
    if (missingDrivers.length > 0)
      log.warn('driver records did not land', { addresses: missingDrivers })

    const host: InProcessHost = await createInProcessHost({
      table: hook.tableEntries(),
      entryTimeoutMs: 30_000,
    })
    hook.bind(host.service.registry)

    const win: InProcessWindow = await host.openWindow(`pocket-dev-${Date.now().toString(36)}`)

    // NOTICE: the harness scheduler is manual; real timers drive it.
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
