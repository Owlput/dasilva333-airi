import type { PluginPlatform, PluginRuntime } from '@proj-airi/plugin-sdk/plugin-host'

import { errorMessageFrom } from '@moeru/std'
import { resolveEntrypointPath, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'

import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from './plugin'

export { bundledManifest, createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'

export interface EnsureMultimodalRuntimeOptions {
  target?: PluginRuntime
}

/**
 * Register multimodal as another destination on the process's one canonical
 * plugin platform. The platform owns discovery, policy, and the module cache;
 * this SDK vocabulary owns only what a multimodal hand-off means.
 */
export async function registerMultimodalRuntimeSdkHook(platform: PluginPlatform): Promise<void> {
  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
}

/**
 * Ensure every allowed multimodal record that has an entry for the requested
 * target has been handed off. Callers supply the already-started canonical
 * platform; this function never creates a second discovery/policy instance.
 */
export async function ensureMultimodalRuntimePlugins(
  platform: PluginPlatform,
  options: EnsureMultimodalRuntimeOptions = {},
): Promise<void> {
  const records = platform.view()
  const addresses = platform.sdkAddresses(MULTIMODAL_SDK_KEY).filter((address) => {
    if (!options.target)
      return true
    const record = records.find(candidate => candidate.address === address)
    return record ? resolveEntrypointPath(record.manifest, options.target) !== null : false
  })
  if (addresses.length === 0)
    throw new Error('The plugin platform discovered no multimodal runtime plugins for this target.')

  const failed: string[] = []
  for (const address of addresses) {
    try {
      if (await platform.ensureLoaded(address) === null) {
        failed.push(address)
        continue
      }
    }
    catch (error) {
      failed.push(`${address} (${errorMessageFrom(error) ?? String(error)})`)
    }
  }
  if (failed.length > 0)
    throw new Error(`Multimodal runtime plugins did not load: ${failed.join(', ')}`)

  const afterLoad = platform.view()
  const notHandedOff = addresses.filter((address) => {
    const status = afterLoad.find(record => record.address === address)
      ?.sdkStatuses[MULTIMODAL_SDK_KEY]
    return status !== SdkStatus.HandedOff
  })
  if (notHandedOff.length > 0)
    throw new Error(`Multimodal runtime plugins did not hand off: ${notHandedOff.join(', ')}`)
}
