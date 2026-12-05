/**
 * The engine directory, filled in.
 *
 * This module is the application's half of the northbound seam. The SDK owns the
 * shape of an engine (`@proj-airi/inference-sdk/engine-contract`); the
 * `plugins/inference-*` packages own which engines exist. Neither may import the
 * other, so this file is the one place where both meet — the same role
 * `./runtime` plays for worker URLs.
 *
 * Everything above it (providers, preload, residency, settings) asks the SDK
 * registry (`findEngineManifests`, `resolveEngine`) instead of importing a
 * plugin's singleton. Adding an engine is then one entry here and no consumer
 * change.
 *
 * Four engines ship a factory rather than a singleton (`moss`, `pocket-tts`,
 * the local vision tagger, background removal). Their singletons live here, next
 * to the registration, so one registration means one instance means one worker;
 * `stores/providers/{moss,pocket}-audio-utils.ts` delegate to these instead of
 * keeping a second copy.
 *
 * Imported by `./index.ts` immediately after `./runtime`: registering never
 * spawns a worker, but resolving one later will, and the worker URLs must be
 * configured by then.
 */

import type { MossEngine } from '@proj-airi/inference-onnxruntime/moss/client'
import type { PocketTtsEngine } from '@proj-airi/inference-onnxruntime/pocket-tts/client'
import type { EngineRegistration } from '@proj-airi/inference-sdk/engine-contract'
import type { BackgroundRemovalEngine } from '@proj-airi/inference-transformers/background-removal/client'
import type { LocalVisionEngine } from '@proj-airi/inference-transformers/blip/client'

import { getKokoroEngine, KOKORO_ENGINE_MANIFEST } from '@proj-airi/inference-kokoro'
import { getNeedleEngine, NEEDLE_ENGINE_MANIFEST } from '@proj-airi/inference-needle/needle/client'
import { FLOWMDM_ENGINE_MANIFEST, getFlowMdmEngine } from '@proj-airi/inference-onnxruntime/flowmdm'
import { getLayaEngine, LAYA_ENGINE_MANIFEST } from '@proj-airi/inference-onnxruntime/laya/client'
import { createMossEngine, MOSS_ENGINE_MANIFEST } from '@proj-airi/inference-onnxruntime/moss/client'
import { createPocketTtsEngine, POCKET_TTS_ENGINE_MANIFEST } from '@proj-airi/inference-onnxruntime/pocket-tts/client'
import { registerEngines } from '@proj-airi/inference-sdk/engine-contract'
import { ATTENTION_GUARD_ENGINE_MANIFEST, getAttentionGuardEngine } from '@proj-airi/inference-transformers/attention-guard/client'
import { BACKGROUND_REMOVAL_ENGINE_MANIFEST, createBackgroundRemovalEngine } from '@proj-airi/inference-transformers/background-removal/client'
import { createLocalVisionEngine, LOCAL_VISION_ENGINE_MANIFEST } from '@proj-airi/inference-transformers/blip/client'
import { getMoondreamEngine, MOONDREAM_ENGINE_MANIFEST } from '@proj-airi/inference-transformers/moondream/client'
import { getWhisperEngine, WHISPER_ENGINE_MANIFEST } from '@proj-airi/inference-transformers/whisper/client'
import { getWebLlmEngine, WEB_LLM_ENGINE_MANIFEST } from '@proj-airi/inference-web-llm/web-llm/client'
import { getWebRwkvEngine, WEB_RWKV_ENGINE_MANIFEST } from '@proj-airi/inference-web-rwkv/web-rwkv/client'
import { getVADEngine, VAD_ENGINE_MANIFEST } from '@proj-airi/vad/client'

/** Give a factory export the singleton lifetime every other engine already has. */
function memoize<T>(create: () => T): () => T {
  let instance: T | null = null
  return () => (instance ??= create())
}

const localVision = memoize(createLocalVisionEngine)
const backgroundRemoval = memoize(createBackgroundRemovalEngine)
const moss = memoize(createMossEngine)
const pocketTts = memoize(createPocketTtsEngine)

/** The WD-tagger engine; one instance for the provider that captions images. */
export function getLocalVisionEngine(): LocalVisionEngine {
  return localVision()
}

/** The MODNet matting engine; one instance for the background-removal surface. */
export function getBackgroundRemovalEngine(): BackgroundRemovalEngine {
  return backgroundRemoval()
}

/** MOSS TTS; the app's only owner of this engine, aliased for existing call sites. */
export async function getMossEngineInstance(): Promise<MossEngine> {
  return moss()
}

/** Pocket TTS; the app's only owner of this engine, aliased for existing call sites. */
export async function getPocketTtsEngineInstance(): Promise<PocketTtsEngine> {
  return pocketTts()
}

/**
 * Every local engine, registered under the id its manifest declares.
 *
 * Ordered by kind so `listEngineManifests()` reads like the taxonomy: convert,
 * generate, decide, measure.
 */
export const ENGINE_REGISTRATIONS: ReadonlyArray<EngineRegistration> = [
  // convert — the same information in another representation
  { manifest: KOKORO_ENGINE_MANIFEST, load: () => getKokoroEngine() },
  { manifest: WHISPER_ENGINE_MANIFEST, load: () => getWhisperEngine() },
  { manifest: LOCAL_VISION_ENGINE_MANIFEST, load: () => getLocalVisionEngine() },
  { manifest: BACKGROUND_REMOVAL_ENGINE_MANIFEST, load: () => getBackgroundRemovalEngine() },
  { manifest: MOSS_ENGINE_MANIFEST, load: () => getMossEngineInstance() },
  { manifest: POCKET_TTS_ENGINE_MANIFEST, load: () => getPocketTtsEngineInstance() },

  // generate — content that was not in the input
  { manifest: WEB_LLM_ENGINE_MANIFEST, load: () => getWebLlmEngine() },
  { manifest: WEB_RWKV_ENGINE_MANIFEST, load: () => getWebRwkvEngine() },
  { manifest: MOONDREAM_ENGINE_MANIFEST, load: () => getMoondreamEngine() },
  { manifest: NEEDLE_ENGINE_MANIFEST, load: () => getNeedleEngine() },
  { manifest: FLOWMDM_ENGINE_MANIFEST, load: () => getFlowMdmEngine() },

  // decide — one outcome from a bounded set
  { manifest: LAYA_ENGINE_MANIFEST, load: () => getLayaEngine() },
  { manifest: ATTENTION_GUARD_ENGINE_MANIFEST, load: () => getAttentionGuardEngine() },

  // measure — a reading over time, with no terminal answer
  { manifest: VAD_ENGINE_MANIFEST, load: () => getVADEngine() },
]

registerEngines(ENGINE_REGISTRATIONS)
