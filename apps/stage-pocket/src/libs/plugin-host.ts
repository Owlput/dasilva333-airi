import type { Logger, PluginPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'

import { createInferenceProviderSdkHook, INFERENCE_PROVIDER_SDK_KEY } from '@proj-airi/inference-sdk/inference-provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from '@proj-airi/multimodal-sdk'
import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'
import { createStoragePolicyStore } from '@proj-airi/plugin-sdk/plugin-host/web'
import { registerProviderCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/catalogue'
import { registerEngineCatalogueAcquisition } from '@proj-airi/stage-ui/libs/inference/engines'

import { createBundledRuntimePluginSource } from './runtime-plugin-source'

const POLICY_STORAGE_KEY = 'airi:plugins:v1'

const log: Logger = {
  debug: () => {},
  info: (message, fields) => console.info(`[plugins] ${fields ? `${message} ${JSON.stringify(fields)}` : message}`),
  warn: (message, fields) => console.warn(`[plugins] ${fields ? `${message} ${JSON.stringify(fields)}` : message}`),
  error: (message, fields) => console.error(`[plugins] ${fields ? `${message} ${JSON.stringify(fields)}` : message}`),
}

export async function startPocketPluginHost(inferenceHost: InferenceHost): Promise<PluginPlatform> {
  const platform = createPlatform({
    store: createStoragePolicyStore(window.localStorage, POLICY_STORAGE_KEY),
    log,
    byteTimeoutMs: 30_000,
  })

  platform.addSource(createBundledRuntimePluginSource())
  await platform.registerSdkHook('providers', createProvidersSdkHook(inferenceHost, log))
  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
  await platform.registerSdkHook(INFERENCE_PROVIDER_SDK_KEY, createInferenceProviderSdkHook())

  registerProviderCatalogueAcquisition({
    ensure: async () => ({ failed: await platform.ensureSdk('providers') }),
  })
  registerEngineCatalogueAcquisition({
    ensure: async () => ({ failed: await platform.ensureSdk('providers') }),
  })

  await platform.start()
  const failed = await platform.ensureSdk(MULTIMODAL_SDK_KEY)
  if (failed.length > 0)
    throw new Error(`Multimodal runtime plugins did not load: ${failed.join(', ')}`)

  return platform
}
