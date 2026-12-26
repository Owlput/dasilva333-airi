import { defineInvoke } from '@moeru/eventa'
import { getElectronEventaContext } from '@proj-airi/electron-vueuse'
import { startMultimodalRuntimeHost } from '@proj-airi/multimodal-sdk/plugin-host'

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
  await startMultimodalRuntimeHost({ sources: [source], target: 'electron-renderer' })
}
