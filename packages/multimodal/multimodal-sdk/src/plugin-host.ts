import type { BundledPluginEntry, Logger, PluginPlatform, PluginRuntime, PluginSource } from '@proj-airi/plugin-sdk/plugin-host'

import { errorMessageFrom } from '@moeru/std'
import { bundledManifest, createBundledSource, createPlatform, resolveEntrypointPath, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'

import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from './plugin'

export interface MultimodalRuntimePluginRecord {
  id: string
  name: string
  description?: string
  /** Byte handle for the package's `plugin.ts` module. The app owns the import. */
  load: () => Promise<unknown>
}

export type StartMultimodalRuntimeHostOptions = {
  log?: Logger
  /** Target whose declared entry a source-discovered package must provide. */
  target?: PluginRuntime
} & (
  | {
    /** In-memory records for callers that already hold a package tree. */
    entries: readonly MultimodalRuntimePluginRecord[]
    sources?: never
  }
  | {
    /** Discovery roots owned by the plugin SDK: memory, filesystem, or HTTP. */
    sources: readonly PluginSource[]
    entries?: never
  }
)

/**
 * Discover bundled multimodal provider packages through the plugin SDK and load
 * their runtime contributions before the app starts using the SDK.
 */
export async function startMultimodalRuntimeHost(options: StartMultimodalRuntimeHostOptions): Promise<PluginPlatform> {
  const platform = createPlatform({
    store: null,
    log: options.log,
  })

  if ('entries' in options && options.entries) {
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
    platform.addSource(createBundledSource('multimodal-bundled', bundledEntries))
  }
  else {
    if (options.sources.length === 0)
      throw new Error('The multimodal runtime host needs at least one plugin source.')
    for (const source of options.sources)
      platform.addSource(source)
  }

  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
  await platform.start()

  if ('sources' in options) {
    const records = platform.view().filter(record => record.category !== 'bridge' && typeof record.address === 'string' && record.manifest !== null)
    const addresses = platform.sdkAddresses(MULTIMODAL_SDK_KEY).filter((address) => {
      if (!options.target)
        return true
      const record = records.find(candidate => candidate.address === address)
      return record ? resolveEntrypointPath(record.manifest, options.target) !== null : false
    })
    if (addresses.length === 0)
      throw new Error('The multimodal runtime host discovered no multimodal runtime plugins.')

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

    const notHandedOff = addresses.filter((address) => {
      const status = platform.view()
        .find(record => record.address === address)
        ?.sdkStatuses[MULTIMODAL_SDK_KEY]
      return status !== SdkStatus.HandedOff
    })
    if (notHandedOff.length > 0)
      throw new Error(`Multimodal runtime plugins did not hand off: ${notHandedOff.join(', ')}`)

    return platform
  }

  if (!('entries' in options) || !options.entries)
    throw new Error('The multimodal runtime host needs plugin entries or sources.')
  const entries = options.entries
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
