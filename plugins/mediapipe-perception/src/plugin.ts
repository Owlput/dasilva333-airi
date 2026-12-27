import { defineInferenceRuntimePlugin } from '@proj-airi/inference-sdk/inference-provider-plugin'
import { defineMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk'

import { createMediaPipeGraphNode } from './multimodal/node'
import { getMediaPipeProvider, MEDIAPIPE_PROVIDER_MANIFEST } from './provider/client'

export const multimodalPlugin = defineMultimodalRuntimePlugin({
  id: 'mediapipe-perception',
  install(registrar) {
    const active = new Set<AbortController>()
    const withdrawNodes = registrar.registerGraphNodes([createMediaPipeGraphNode(active)])
    return () => {
      for (const session of active)
        session.abort()
      active.clear()
      withdrawNodes()
    }
  },
})

/**
 * The inference contribution owns the single pose output. The sink only
 * forwards that provider stream; it does not define another output.
 */
export const inferencePlugin = defineInferenceRuntimePlugin({
  id: 'mediapipe-perception',
  install(registrar) {
    const withdrawProvider = registrar.registerProvider({
      manifest: MEDIAPIPE_PROVIDER_MANIFEST,
      load: () => getMediaPipeProvider(),
    })
    return () => {
      withdrawProvider()
      getMediaPipeProvider().terminate()
    }
  },
})

export default multimodalPlugin
