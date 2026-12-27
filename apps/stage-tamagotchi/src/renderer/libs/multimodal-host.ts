import { defineInvoke } from '@moeru/eventa'
import { getElectronEventaContext } from '@proj-airi/electron-vueuse'
import { createInferenceProviderSdkHook, INFERENCE_PROVIDER_SDK_KEY } from '@proj-airi/inference-sdk/inference-provider-plugin'
import { createMultimodalRuntimeSdkHook, MULTIMODAL_SDK_KEY } from '@proj-airi/multimodal-sdk'
import { ensureMultimodalRuntimePlugins } from '@proj-airi/multimodal-sdk/plugin-host'
import { createPlatform } from '@proj-airi/plugin-sdk/plugin-host'

import { electronPluginRelayList } from '../../shared/eventa'
import { createRelaySource } from './plugin-host/relay'

/**
 * Secondary renderer windows do not own the provider platform. They still read
 * the same canonical relay root, and load only the multimodal target packages
 * discovered there.
 */
export async function startRendererMultimodalHost(): Promise<void> {
  const ctx = getElectronEventaContext()
  if (!ctx)
    return

  const list = defineInvoke(ctx, electronPluginRelayList)
  const source = createRelaySource({
    id: 'multimodal-relay',
    category: 'bundled',
    list: async () => (await list()).filter(entry => entry.enabled),
  })
  // This secondary window owns no provider/driver plugin platform, so its one
  // platform is the multimodal-capable canonical platform for the window.
  const platform = createPlatform({ store: null })
  await platform.registerSdkHook(MULTIMODAL_SDK_KEY, createMultimodalRuntimeSdkHook())
  await platform.registerSdkHook(INFERENCE_PROVIDER_SDK_KEY, createInferenceProviderSdkHook())
  platform.addSource(source)
  await platform.start()
  await ensureMultimodalRuntimePlugins(platform, { target: 'electron-renderer' })
}
