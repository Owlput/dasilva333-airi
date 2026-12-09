/**
 * The provider directory, filled in.
 *
 * This module is the application's half of the northbound seam. The SDK owns the
 * shape of a provider (`@proj-airi/inference-sdk/provider-contract`); the
 * `plugins/inference-*` packages own which providers exist. Neither may import the
 * other, so this file is the one place where both meet — the same role
 * `./runtime` plays for worker URLs.
 *
 * Everything above it (providers, preload, residency, settings) asks the SDK
 * registry (`findProviderManifests`, `resolveProvider`) instead of importing a
 * plugin's singleton. Adding a provider is then one entry here and no consumer
 * change.
 *
 * Four providers ship a factory rather than a singleton (`moss`, `pocket-tts`,
 * the local vision tagger, background removal). Their singletons live here, next
 * to the registration, so one registration means one instance means one worker;
 * `stores/providers/{moss,pocket}-audio-utils.ts` delegate to these instead of
 * keeping a second copy.
 *
 * Imported by `./index.ts` immediately after `./runtime`: registering never
 * spawns a worker, but resolving one later will, and the worker URLs must be
 * configured by then.
 */

import type { MossProvider } from '@proj-airi/inference-onnxruntime/moss/client'
import type { PocketTtsProvider } from '@proj-airi/inference-onnxruntime/pocket-tts/client'
import type { ProviderRegistration } from '@proj-airi/inference-sdk/provider-contract'
import type { BackgroundRemovalProvider } from '@proj-airi/inference-transformers/background-removal/client'
import type { LocalVisionProvider } from '@proj-airi/inference-transformers/blip/client'

import { getKokoroProvider, KOKORO_PROVIDER_MANIFEST } from '@proj-airi/inference-kokoro'
import { getNeedleProvider, NEEDLE_PROVIDER_MANIFEST } from '@proj-airi/inference-needle/needle/client'
import { FLOWMDM_PROVIDER_MANIFEST, getFlowMdmProvider } from '@proj-airi/inference-onnxruntime/flowmdm'
import { getLayaProvider, LAYA_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/laya/client'
import { createMossProvider, MOSS_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/moss/client'
import { createPocketTtsProvider, POCKET_TTS_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/pocket-tts/client'
import { registerProviders } from '@proj-airi/inference-sdk/provider-contract'
import { ATTENTION_GUARD_PROVIDER_MANIFEST, getAttentionGuardProvider } from '@proj-airi/inference-transformers/attention-guard/client'
import { BACKGROUND_REMOVAL_PROVIDER_MANIFEST, createBackgroundRemovalProvider } from '@proj-airi/inference-transformers/background-removal/client'
import { createLocalVisionProvider, LOCAL_VISION_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/blip/client'
import { getMoondreamProvider, MOONDREAM_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/moondream/client'
import { getWhisperProvider, WHISPER_PROVIDER_MANIFEST } from '@proj-airi/inference-transformers/whisper/client'
import { getWebLlmProvider, WEB_LLM_PROVIDER_MANIFEST } from '@proj-airi/inference-web-llm/web-llm/client'
import { getWebRwkvProvider, WEB_RWKV_PROVIDER_MANIFEST } from '@proj-airi/inference-web-rwkv/web-rwkv/client'
import { getVADProvider, VAD_PROVIDER_MANIFEST } from '@proj-airi/vad/client'

/** Give a factory export the singleton lifetime every other provider already has. */
function memoize<T>(create: () => T): () => T {
  let instance: T | null = null
  return () => (instance ??= create())
}

const localVision = memoize(createLocalVisionProvider)
const backgroundRemoval = memoize(createBackgroundRemovalProvider)
const moss = memoize(createMossProvider)
const pocketTts = memoize(createPocketTtsProvider)

/** The WD-tagger provider; one instance for the provider that captions images. */
export function getLocalVisionProvider(): LocalVisionProvider {
  return localVision()
}

/** The MODNet matting provider; one instance for the background-removal surface. */
export function getBackgroundRemovalProvider(): BackgroundRemovalProvider {
  return backgroundRemoval()
}

/** MOSS TTS; the app's only owner of this provider, aliased for existing call sites. */
export async function getMossProvider(): Promise<MossProvider> {
  return moss()
}

/** Pocket TTS; the app's only owner of this provider, aliased for existing call sites. */
export async function getPocketTtsProvider(): Promise<PocketTtsProvider> {
  return pocketTts()
}

/**
 * Every local provider, registered under the id its manifest declares.
 *
 * Ordered by kind so `listProviderManifests()` reads like the taxonomy: convert,
 * generate, decide, measure.
 */
export const PROVIDER_REGISTRATIONS: ReadonlyArray<ProviderRegistration> = [
  // convert — the same information in another representation
  { manifest: KOKORO_PROVIDER_MANIFEST, load: () => getKokoroProvider() },
  { manifest: WHISPER_PROVIDER_MANIFEST, load: () => getWhisperProvider() },
  { manifest: LOCAL_VISION_PROVIDER_MANIFEST, load: () => getLocalVisionProvider() },
  { manifest: BACKGROUND_REMOVAL_PROVIDER_MANIFEST, load: () => getBackgroundRemovalProvider() },
  { manifest: MOSS_PROVIDER_MANIFEST, load: () => getMossProvider() },
  { manifest: POCKET_TTS_PROVIDER_MANIFEST, load: () => getPocketTtsProvider() },

  // generate — content that was not in the input
  { manifest: WEB_LLM_PROVIDER_MANIFEST, load: () => getWebLlmProvider() },
  { manifest: WEB_RWKV_PROVIDER_MANIFEST, load: () => getWebRwkvProvider() },
  { manifest: MOONDREAM_PROVIDER_MANIFEST, load: () => getMoondreamProvider() },
  { manifest: NEEDLE_PROVIDER_MANIFEST, load: () => getNeedleProvider() },
  { manifest: FLOWMDM_PROVIDER_MANIFEST, load: () => getFlowMdmProvider() },

  // decide — one outcome from a bounded set
  { manifest: LAYA_PROVIDER_MANIFEST, load: () => getLayaProvider() },
  { manifest: ATTENTION_GUARD_PROVIDER_MANIFEST, load: () => getAttentionGuardProvider() },

  // measure — a reading over time, with no terminal answer
  { manifest: VAD_PROVIDER_MANIFEST, load: () => getVADProvider() },
]

registerProviders(PROVIDER_REGISTRATIONS)
