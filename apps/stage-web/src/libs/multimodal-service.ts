import type { SourceConnection } from '@proj-airi/multimodal-sdk'

import {
  createMediaHost,
  getBrowserCaptureRuntime,
  MultimodalGraphHost,
} from '@proj-airi/multimodal-sdk'

export const WEB_CAMERA_SOURCE_ID = 'web-camera'

function createWebCameraSource(): SourceConnection {
  return {
    id: WEB_CAMERA_SOURCE_ID,
    label: 'Camera',
    kind: 'media-stream',
    declaration: {
      mediaKinds: ['video'],
      evidence: ['picture'],
      timing: 'live',
    },
    async open({ signal }) {
      // Resolve the plugin-provided camera runtime lazily. The platform starts
      // before the plugin platform finishes loading its multimodal runtime.
      const camera = getBrowserCaptureRuntime().cameraSource()
      return await camera.open({ signal })
    },
  }
}

export function createWebMultimodalHost(scopeId: string): MultimodalGraphHost {
  const graphHost = new MultimodalGraphHost({
    host: createMediaHost({ id: `web-multimodal:${scopeId}` }),
  })
  graphHost.host.registerSource(createWebCameraSource())
  return graphHost
}
