/**
 * The app's job, done for the test suite.
 *
 * The SDK deliberately cannot own worker entry points: the `?worker&url` import
 * has to appear in the build that will emit the worker, so every host names one
 * line per engine (`packages/stage-ui/src/libs/inference/runtime.ts` does it for
 * the app). This is that same binding for this suite, plus a status sink that
 * writes to the test console so a load can be watched while it happens.
 *
 * Only the URL string is imported, so pulling this in does not pull an engine's
 * runtime into the test chunk — a worker's dependencies stay in the worker until
 * it is spawned.
 */

import type { InferenceEngineKind } from '@proj-airi/inference-sdk/runtime'
import type { InferenceModelStatus } from '@proj-airi/inference-sdk/status'

import kokoroWorkerUrl from '@proj-airi/inference-kokoro/kokoro/worker.ts?worker&url'
import needleWorkerUrl from '@proj-airi/inference-needle/needle/worker.ts?worker&url'
import layaWorkerUrl from '@proj-airi/inference-onnxruntime/laya/worker.ts?worker&url'
import mossWorkerUrl from '@proj-airi/inference-onnxruntime/moss/worker.ts?worker&url'
import pocketTtsWorkerUrl from '@proj-airi/inference-onnxruntime/pocket-tts/worker.ts?worker&url'
import attentionGuardWorkerUrl from '@proj-airi/inference-transformers/attention-guard/worker.ts?worker&url'
import backgroundRemovalWorkerUrl from '@proj-airi/inference-transformers/background-removal/worker.ts?worker&url'
import blipWorkerUrl from '@proj-airi/inference-transformers/blip/worker.ts?worker&url'
import moondreamWorkerUrl from '@proj-airi/inference-transformers/moondream/worker.ts?worker&url'
import vadWorkerUrl from '@proj-airi/inference-transformers/vad/worker.ts?worker&url'
import whisperWorkerUrl from '@proj-airi/inference-transformers/whisper/worker.ts?worker&url'
import webLlmWorkerUrl from '@proj-airi/inference-web-llm/web-llm/worker.ts?worker&url'
import webRwkvWorkerUrl from '@proj-airi/inference-web-rwkv/web-rwkv/worker.ts?worker&url'

import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

/**
 * Every spawn slot the suite drives.
 *
 * Typed as a complete record so an engine kind added to the SDK without a worker
 * here is a compile error, exactly as the app's copy of this map is.
 */
const WORKER_URLS: Record<InferenceEngineKind, string> = {
  'attention-guard': attentionGuardWorkerUrl,
  'background-removal': backgroundRemovalWorkerUrl,
  'blip': blipWorkerUrl,
  'kokoro': kokoroWorkerUrl,
  'laya': layaWorkerUrl,
  'moondream': moondreamWorkerUrl,
  'moss': mossWorkerUrl,
  'needle': needleWorkerUrl,
  'pocket-tts': pocketTtsWorkerUrl,
  'vad': vadWorkerUrl,
  'web-llm': webLlmWorkerUrl,
  'web-rwkv': webRwkvWorkerUrl,
  'whisper': whisperWorkerUrl,
}

/** Load progress is the slowest thing in a cold run, so it is worth reading. */
function reportStatus(modelId: string, patch: Partial<Omit<InferenceModelStatus, 'modelId'>>): void {
  const percent = patch.progress?.percent
  const detail = typeof percent === 'number' ? ` ${Math.round(percent)}%` : ''
  console.info(`[inference-e2e] status ${modelId}: ${patch.state ?? 'update'}${detail}`)
}

configureInferenceRuntime({
  createWorker: kind => new Worker(WORKER_URLS[kind], { type: 'module' }),
  updateStatus: reportStatus,
  removeStatus: modelId => console.info(`[inference-e2e] status ${modelId}: removed`),
  // The suite has no Capacitor bridge; native model caches are a desktop concern.
  nativeModelCache: {
    list: async () => ({ models: [], totalSizeBytes: 0 }),
    delete: async () => undefined,
  },
})
