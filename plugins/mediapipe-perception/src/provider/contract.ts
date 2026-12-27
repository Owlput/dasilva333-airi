import type { PoseFrame } from '@proj-airi/inference-sdk/provider-contract'

import type { MocapJob } from '../types'

import { defineWorkerContract, unaryOp } from '@proj-airi/worker-sdk/contract'

export interface MediaPipeInferRequest {
  image: ImageData
  timestamp: number
  jobs: readonly MocapJob[]
}

export interface MediaPipeBackendReady {
  backend: 'mediapipe'
}

export const mediaPipeWorkerContract = defineWorkerContract({
  kind: 'mediapipe-perception',
  ops: {
    load: unaryOp<void, MediaPipeBackendReady>(),
    infer: unaryOp<MediaPipeInferRequest, PoseFrame>(),
    reset: unaryOp<void, void>(),
  },
})
