/**
 * The inference capabilities a provider plugin installs: streaming transcription, the
 * embedding status sink and worker, motion export to VRMA.
 *
 * - installer: a plugin's `install(host)` calls `addService`; `configureInferenceHost`
 *   is the same registry for a caller that is not a plugin (tests)
 * - reader: `requireInferenceHostCapability('streamInputTranscription')(stream, options)`
 */

import type {
  ProviderPluginService,
} from '@proj-airi/inference-sdk/provider-plugin'

import type { SearchCandidate } from '../search/hybrid-scorer'

import {
  getProviderPluginService,
  requireProviderPluginService,
  resetProviderPluginServices,
  setProviderPluginService,
} from '@proj-airi/inference-sdk/provider-plugin'

/** One streaming transcription run over a live microphone stream. */
export interface StreamingTranscriptionOptions {
  language?: string
  continuous?: boolean
  interimResults?: boolean
  maxAlternatives?: number
  abortSignal?: AbortSignal
  /** A sentence was recognized; more may follow in the same run. */
  onSentenceEnd?: (text: string) => void
  /** The run ended and this is everything it heard. */
  onSpeechEnd?: (text: string) => void
  onError?: (message: string) => void
}

/**
 * The handle a streaming run returns; `recognition` travels with it and is stopped on
 * teardown.
 */
export interface StreamingTranscriptionSession {
  textStream?: ReadableStream<string>
  recognition?: unknown
}

export interface EmbeddingSearchDocument {
  id: string
  characterId?: string
  content: string
  kind: string
  timestamp: string
  source: string
}

export interface EmbeddingSearchSnapshot {
  documents: EmbeddingSearchDocument[]
}

/**
 * The embedding worker as the memory index uses it: persist, index, search, and read
 * back documents plus raw hits.
 */
export interface EmbeddingSearchWorker {
  init: (snapshot?: unknown) => Promise<unknown>
  persist: () => Promise<EmbeddingSearchSnapshot>
  index: (documents: unknown[]) => Promise<unknown>
  remove: (id: string) => Promise<void>
  search: (
    query: string,
    limit: number,
    characterId?: string,
    temporalHooks?: unknown[],
    signal?: AbortSignal,
    queryVector?: unknown,
  ) => Promise<{
    documents: EmbeddingSearchDocument[]
    queryVector?: unknown
    vectorHits: SearchCandidate[]
    keywordHits: SearchCandidate[]
  }>
}

/** What an embedding engine reports while it loads or indexes. Opaque: forwarded as-is. */
export type EmbeddingStatusUpdate = Record<string, unknown>

export interface InferenceHostCapabilities {
  /**
   * Start a streaming transcription run over `stream`. Returns a handle with
   * `textStream` (closes when the run ends) and the engine's `recognition` object.
   */
  streamInputTranscription?: (
    stream: MediaStream,
    options?: StreamingTranscriptionOptions,
  ) => StreamingTranscriptionSession

  /** Install the app's status sink into the embedding engine. Call once. */
  configureEmbeddingStatusSink?: (sink: (modelId: string, update: EmbeddingStatusUpdate) => void) => void

  /** The embedding worker instance the memory index runs through. */
  embeddingSearchWorker?: EmbeddingSearchWorker

  /** `${features}, ${seqLen}, ${onLog}` → a `.vrma` clip the avatar driver can play. */
  exportMotionToVRMA?: (
    motionDataNormalized: Float32Array,
    sequenceLength?: number,
    onLog?: (message: string) => void,
  ) => Uint8Array
}

/**
 * Install capabilities, merging with existing ones; a later call wins on the keys it
 * sets.
 */
export function configureInferenceHost(next: InferenceHostCapabilities): void {
  if (next.streamInputTranscription)
    setProviderPluginService('streamInputTranscription', next.streamInputTranscription)
  if (next.configureEmbeddingStatusSink)
    setProviderPluginService('configureEmbeddingStatusSink', next.configureEmbeddingStatusSink)
  if (next.embeddingSearchWorker)
    setProviderPluginService('embeddingSearchWorker', next.embeddingSearchWorker)
  if (next.exportMotionToVRMA)
    setProviderPluginService('exportMotionToVRMA', next.exportMotionToVRMA)
}

/** What the plugins have installed so far. Empty before configuration. */
export function getInferenceHostCapabilities(): Readonly<InferenceHostCapabilities> {
  return {
    streamInputTranscription: getProviderPluginService<InferenceHostCapabilities['streamInputTranscription']>('streamInputTranscription'),
    configureEmbeddingStatusSink: getProviderPluginService<InferenceHostCapabilities['configureEmbeddingStatusSink']>('configureEmbeddingStatusSink'),
    embeddingSearchWorker: getProviderPluginService<InferenceHostCapabilities['embeddingSearchWorker']>('embeddingSearchWorker'),
    exportMotionToVRMA: getProviderPluginService<InferenceHostCapabilities['exportMotionToVRMA']>('exportMotionToVRMA'),
  }
}

/**
 * One capability, guaranteed present; throws when no plugin installs it, rather than
 * returning `undefined`.
 */
export function requireInferenceHostCapability<K extends keyof InferenceHostCapabilities>(
  key: K,
): NonNullable<InferenceHostCapabilities[K]> {
  return requireProviderPluginService<NonNullable<InferenceHostCapabilities[K]>>(key as ProviderPluginService)
}

/** Drop every capability. For tests. */
export function resetInferenceHostCapabilities(): void {
  resetProviderPluginServices()
}
