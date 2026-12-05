/**
 * Binds this application to the local inference SDK.
 *
 * The adapters (worker bindings) live in `@proj-airi/inference-sdk` now, but the
 * SDK deliberately cannot own three things that belong here:
 *
 * - **Worker scripts.** Only this package knows where its workers are and how
 *   Vite should emit them, so each engine is imported here as a
 *   `?worker&url` entry and handed over as a factory.
 * - **UI status state.** `use-inference-status` is this app's reactive store;
 *   the SDK pushes patches into it through the injected sink.
 * - **The native bridge.** `NativeAI` is a Capacitor plugin this app ships;
 *   the SDK only sees a list/delete cache interface.
 *
 * Side-effect module: importing it configures the SDK. `./index.ts` imports it
 * above its re-exports so any app module that reaches the inference barrel
 * (directly or through `@proj-airi/stage-ui/libs/inference`) always loads this
 * module before an adapter can spawn a worker.
 */

import type { InferenceEngineKind } from '@proj-airi/inference-sdk/runtime'

import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

import attentionGuardWorkerUrl from '../../workers/attention-guard/worker.ts?worker&url'
import backgroundRemovalWorkerUrl from '../../workers/background-removal/worker.ts?worker&url'
import blipWorkerUrl from '../../workers/blip/worker.ts?worker&url'
import kokoroWorkerUrl from '../../workers/kokoro/worker.ts?worker&url'
import layaWorkerUrl from '../../workers/laya/worker.ts?worker&url'
import moondreamWorkerUrl from '../../workers/moondream/worker.ts?worker&url'
import mossWorkerUrl from '../../workers/moss/worker.ts?worker&url'
import needleWorkerUrl from '../../workers/needle/worker.ts?worker&url'
import pocketTtsWorkerUrl from '../../workers/pocket-tts/worker.ts?worker&url'
import vadWorkerUrl from '../../workers/vad/vad.worker.ts?worker&url'
import webLlmWorkerUrl from '../../workers/web-llm/worker.ts?worker&url'
import webRwkvWorkerUrl from '../../workers/web-rwkv/worker.ts?worker&url'
import whisperWorkerUrl from '../workers/worker.ts?worker&url'

import { removeInferenceStatus, updateInferenceStatus } from '../../composables/use-inference-status'
import { NativeAI } from '../native-ai'

// One entry per engine kind the SDK adapters spawn. Typed as a complete record
// so adding an adapter/engine kind without a worker here is a compile error.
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

configureInferenceRuntime({
  createWorker: kind => new Worker(WORKER_URLS[kind], { type: 'module' }),
  updateStatus: updateInferenceStatus,
  removeStatus: removeInferenceStatus,
  nativeModelCache: {
    list: () => NativeAI.listCachedModels(),
    delete: modelId => NativeAI.deleteCachedModel({ modelId }),
  },
})
