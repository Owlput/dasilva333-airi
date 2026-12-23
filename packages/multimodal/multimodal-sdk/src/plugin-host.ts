import type { BundledPluginEntry, Logger, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { errorMessageFrom } from '@moeru/std'
import { bundledManifest, createBundledSource, createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'

import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from './plugin'

export interface MultimodalRuntimePluginRecord {
  id: string
  name: string
  description?: string
  /** Byte handle for the package's `plugin.ts` module. The app owns the import. */
  load: () => Promise<unknown>
}

export interface StartMultimodalRuntimeHostOptions {
  /** First-party multimodal runtime packages, supplied by the app's composition root. */
  entries: readonly MultimodalRuntimePluginRecord[]
  log?: Logger
}

/**
 * Discover bundled multimodal provider packages through the plugin SDK and load
 * their runtime contributions before the app starts using the SDK.
 */
export async function startMultimodalRuntimeHost(options: StartMultimodalRuntimeHostOptions): Promise<PluginPlatform> {
  const entries = [...options.entries]
  if (entries.length === 0)
    throw new Error('The multimodal runtime host needs at least one bundled provider record.')

  const bundledEntries: BundledPluginEntry[] = entries.map(entry => ({
    manifest: bundledManifest({
      id: entry.id,
      name: entry.name,
      sdkKeys: [MULTIMODAL_SDK_KEY],
      description: entry.description,
    }),
    load: entry.load,
  }))

  const platform = createPlatform({
    store: null,
    log: options.log,
  })
  platform.addSource(createBundledSource('multimodal-bundled', bundledEntries))
  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
  await platform.start()

  const failed: string[] = []
  for (const address of entries.map(entry => entry.id)) {
    try {
      if (await platform.ensureLoaded(address) === null) {
        failed.push(address)
        continue
      }
      const status = platform.view()
        .find(record => record.address === address)
        ?.sdkStatuses[MULTIMODAL_SDK_KEY]
      if (status !== SdkStatus.HandedOff)
        failed.push(`${address} (${status ?? 'no hand-off status'})`)
    }
    catch (error) {
      failed.push(`${address} (${errorMessageFrom(error) ?? (String(error))})`)
    }
  }

  if (failed.length > 0)
    throw new Error(`Multimodal runtime plugins did not load: ${failed.join(', ')}`)

  return platform
}
