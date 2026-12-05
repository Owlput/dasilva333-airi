/**
 * Binds this application to the local inference SDK.
 *
 * The adapters (worker bindings) live in `@proj-airi/inference-sdk` now, but the
 * SDK deliberately cannot own three things that belong here:
 *
 * - **Worker entry points.** The worker *scripts* belong to the plugin packages
 *   (`@proj-airi/inference-*`), but a package cannot ask Vite to emit a worker
 *   from its own source — the `?worker&url` import has to appear in the app
 *   build. So this module is the single place that names each entry, one import
 *   per engine, and hands the URL over as a factory.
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
