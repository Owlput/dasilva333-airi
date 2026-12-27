/**
 * Local engine directory: the engines behind the local provider definitions.
 *
 * - `registerLocalEngines()` — registers every engine; called once by `plugin.ts`
 * - `configureInferenceHost({ ... })` — wires the capabilities this module exports
 * - `resolveProvider('kokoro')` — resolves an engine by manifest id
 *
 * Registration is data only (manifest plus loader); the worker spawns on first resolve.
 * Loaders return the plugin singletons, so one registration is one instance.
 */

import type { ProviderRegistration } from '@proj-airi/inference-sdk/provider-contract'

import { getKokoroProvider, KOKORO_PROVIDER_MANIFEST } from '@proj-airi/inference-kokoro'
import { getNeedleProvider, NEEDLE_PROVIDER_MANIFEST } from '@proj-airi/inference-needle/needle/client'
import { registerNeedleStore } from '@proj-airi/inference-needle/needle/store'
import { FLOWMDM_PROVIDER_MANIFEST, getFlowMdmProvider } from '@proj-airi/inference-onnxruntime/flowmdm'
import { getLayaProvider, LAYA_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/laya/client'
import { registerLayaStore } from '@proj-airi/inference-onnxruntime/laya/store'
import { MOSS_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/moss/client'
import { registerMossStore } from '@proj-airi/inference-onnxruntime/moss/store'
import { POCKET_TTS_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/pocket-tts/client'
import { registerProviders } from '@proj-airi/inference-sdk/provider-contract'
import { ATTENTION_GUARD_PROVIDER_MANIFEST, getAttentionGuardProvider } from '@proj-airi/inference-transformers/attention-guard/client'
import { BACKGROUND_REMOVAL_PROVIDER_MANIFEST, createBackgroundRemovalProvider } from '@proj-airi/inference-transformers/background-removal/client'
import { LOCAL_VISION_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/blip/client'
import { getMoondreamProvider, MOONDREAM_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/moondream/client'
import { getWhisperProvider, WHISPER_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/whisper/client'
import { getWebLlmProvider, WEB_LLM_PROVIDER_MANIFEST } from '@proj-airi/inference-web-llm/web-llm/client'
import { registerWebLlmStore } from '@proj-airi/inference-web-llm/web-llm/store'
import { getWebRwkvProvider, WEB_RWKV_PROVIDER_MANIFEST } from '@proj-airi/inference-web-rwkv/web-rwkv/client'
import { registerWebRwkvStore } from '@proj-airi/inference-web-rwkv/web-rwkv/store'
import { getVADProvider, VAD_PROVIDER_MANIFEST } from '@proj-airi/vad/client'

import { getMossProvider } from './audio/moss'
import { getPocketTtsProvider } from './audio/pocket'
import { registerAppleCoreAI } from './providers/apple-core-ai/registration'
import { getVisionProvider } from './providers/blip-local'

// Background removal exports a factory, not a getter; this module holds the one
// instance shared by the registration and the devtools page.
let backgroundRemoval: ReturnType<typeof createBackgroundRemovalProvider> | null = null

function getBackgroundRemovalProvider(): ReturnType<typeof createBackgroundRemovalProvider> {
  return (backgroundRemoval ??= createBackgroundRemovalProvider())
}

/** Every local provider, ordered by kind: convert, generate, decide, measure. */
export const LOCAL_ENGINE_REGISTRATIONS: ReadonlyArray<ProviderRegistration> = [
  // convert — the same information in another representation
  {
    manifest: KOKORO_PROVIDER_MANIFEST,
    load: () => getKokoroProvider(),
  },
  {
    manifest: WHISPER_PROVIDER_MANIFEST,
    load: () => getWhisperProvider(),
  },
  {
    manifest: LOCAL_VISION_PROVIDER_MANIFEST,
    load: () => getVisionProvider(),
  },
  {
    manifest: BACKGROUND_REMOVAL_PROVIDER_MANIFEST,
    load: () => getBackgroundRemovalProvider(),
  },
  {
    manifest: MOSS_PROVIDER_MANIFEST,
    load: () => getMossProvider(),
  },
  {
    manifest: POCKET_TTS_PROVIDER_MANIFEST,
    load: () => getPocketTtsProvider(),
  },

  // generate — content that was not in the input
  {
    manifest: WEB_LLM_PROVIDER_MANIFEST,
    load: () => getWebLlmProvider(),
  },
  {
    manifest: WEB_RWKV_PROVIDER_MANIFEST,
    load: () => getWebRwkvProvider(),
  },
  {
    manifest: MOONDREAM_PROVIDER_MANIFEST,
    load: () => getMoondreamProvider(),
  },
  {
    manifest: NEEDLE_PROVIDER_MANIFEST,
    load: () => getNeedleProvider(),
  },
  {
    manifest: FLOWMDM_PROVIDER_MANIFEST,
    load: () => getFlowMdmProvider(),
  },

  // decide — one outcome from a bounded set
  {
    manifest: LAYA_PROVIDER_MANIFEST,
    load: () => getLayaProvider(),
  },
  {
    manifest: ATTENTION_GUARD_PROVIDER_MANIFEST,
    load: () => getAttentionGuardProvider(),
  },

  // measure — a reading over time, with no terminal answer
  {
    manifest: VAD_PROVIDER_MANIFEST,
    load: () => getVADProvider(),
  },
]

/** Register every local engine with the SDK directory, and the cache scope each one owns. Idempotent. */
export function registerLocalEngines(): void {
  registerProviders(LOCAL_ENGINE_REGISTRATIONS)
  // Apple Core AI is not a universal engine: its registration, bridge, native
  // cache adapter and cache store all appear only on an Apple-native target.
  registerAppleCoreAI()

  // An engine with its own cache scope registers it here; the app reads the registry and
  // never names a scope.
  registerLayaStore()
  registerWebLlmStore()
  registerWebRwkvStore()
  registerNeedleStore()
  registerMossStore()
}

/**
 * Browser streaming transcription over a live `MediaStream`. Not a provider call:
 * the engine pushes partial transcripts on its own callbacks while audio plays.
 */
export { streamWebSpeechAPITranscription } from './providers/browser-web-speech-api'

/** FlowMDM motion features → a `.vrma` clip. `(features, seqLen?, onLog?) => Uint8Array`. */

/** The embedding worker the app's memory index runs through, and its status sink. */
export { configureEmbeddingStatusSink, searchWorker } from '@proj-airi/inference-transformers/embeddings'
