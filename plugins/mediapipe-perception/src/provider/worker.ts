import type { PoseFrame } from '@proj-airi/inference-sdk/provider-contract'

import type { MediaPipeInferRequest } from './contract'

import { serveInferenceProvider } from '@proj-airi/inference-sdk/provider-host'

import { createMediaPipeBackend } from '../backends/mediapipe'
import { mediaPipeWorkerContract } from './contract'

const backendConfig = {
  enabled: { pose: true, hands: true, face: true },
  hz: { pose: 60, hands: 60, face: 60 },
  maxPeople: 1 as const,
}

let backend: ReturnType<typeof createMediaPipeBackend> | undefined

async function ensureBackend(): Promise<NonNullable<typeof backend>> {
  if (backend)
    return backend
  const next = createMediaPipeBackend()
  await next.init(backendConfig)
  backend = next
  return next
}

async function load() {
  await ensureBackend()
  return { backend: 'mediapipe' as const }
}

async function infer(request: MediaPipeInferRequest): Promise<PoseFrame> {
  const current = await ensureBackend()
  const partial = await current.run(request.image, [...request.jobs], request.timestamp)
  return {
    t: request.timestamp,
    width: request.image.width,
    height: request.image.height,
    ...partial,
  }
}

function reset(): void {
  backend?.close?.()
  backend = undefined
}

serveInferenceProvider(mediaPipeWorkerContract, { load, infer, reset })
