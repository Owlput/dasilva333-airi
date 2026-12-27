import type { PluginPlatform, PluginRuntime } from '@proj-airi/plugin-sdk/plugin-host'

import { errorMessageFrom } from '@moeru/std'
import { resolveEntrypointPath, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'

import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from './plugin'

export { bundledManifest, createBundledSource, createPlatform } from '@proj-airi/plugin-sdk/plugin-host'

export interface EnsureMultimodalRuntimeOptions {
  target?: PluginRuntime
  /**
   * Leave selected multimodal records unloaded. The web host uses this to
   * defer a plugin that also contributes an inference provider until the user
   * actually selects a local provider.
   */
  skip?: (record: ReturnType<PluginPlatform['view']>[number]) => boolean
}

let registeredPlatform: PluginPlatform | undefined

/**
 * Register multimodal as another destination on the process's one canonical
 * plugin platform. The platform owns discovery, policy, and the module cache;
 * this SDK vocabulary owns only what a multimodal hand-off means.
 */
export async function registerMultimodalRuntimeSdkHook(platform: PluginPlatform): Promise<void> {
  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
  registeredPlatform = platform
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
  const candidates = platform.sdkAddresses(MULTIMODAL_SDK_KEY)
  if (candidates.length === 0)
    throw new Error('The plugin platform discovered no multimodal runtime plugins for this target.')

  const targetMatches = candidates.filter((address) => {
    const record = records.find(candidate => candidate.address === address)
    if (!options.target)
      return true
    return record ? resolveEntrypointPath(record.manifest, options.target) !== null : false
  })
  if (targetMatches.length === 0)
    throw new Error('The plugin platform discovered no multimodal runtime plugins for this target.')
  const addresses = targetMatches.filter((address) => {
    const record = records.find(candidate => candidate.address === address)
    return !(record && options.skip?.(record))
  })
  if (addresses.length === 0)
    return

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

/**
 * Load one selected multimodal record after boot. This is how a workshop keeps
 * an inference-capable runtime plugin out of a preview tab until that tab
 * actually becomes a local provider host.
 */
export async function ensureMultimodalRuntimePlugin(
  select: (record: ReturnType<PluginPlatform['view']>[number]) => boolean,
): Promise<void> {
  const platform = registeredPlatform
  if (!platform)
    throw new Error('No multimodal runtime SDK hook has been registered on a plugin platform.')
  const records = platform.view().filter(select)
  if (records.length === 0)
    throw new Error('The plugin platform discovered no matching multimodal runtime plugin.')
  for (const record of records) {
    if (await platform.ensureLoaded(record.address) === null)
      throw new Error(`Multimodal runtime plugin ${record.address} did not load.`)
  }
  const afterLoad = platform.view()
  for (const record of records) {
    const status = afterLoad.find(entry => entry.address === record.address)?.sdkStatuses[MULTIMODAL_SDK_KEY]
    if (status !== SdkStatus.HandedOff)
      throw new Error(`Multimodal runtime plugin ${record.address} did not hand off.`)
  }
}
