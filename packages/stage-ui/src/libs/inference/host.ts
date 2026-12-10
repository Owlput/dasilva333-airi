/**
 * The inference capabilities the app must supply, and the interfaces they satisfy.
 *
 * `packages/` modules may not import an engine or provider package, so the ones
 * called directly by app UI — rather than through `invoke` — are declared here and
 * filled in by the composition root.
 *
 * Usage:
 *
 * ```ts
 * // apps/<app>/src/providers.ts
 * configureInferenceHost({
 *   streamInputTranscription: streamWebSpeechAPITranscription,
 *   configureEmbeddingStatusSink,
 *   embeddingSearchWorker: searchWorker,
 *   exportMotionToVRMA: exportFlowMDMToVRMA,
 *   streamTranscriptionExecutors: { 'aliyun-nls-transcription': streamAliyunTranscription },
 * })
 *
 * // any module
 * const { textStream } = requireInferenceHostCapability('streamInputTranscription')(stream, options)
 * ```
 *
 * Accessors are functions, not module-scope reads: the app may configure after this
 * module is first evaluated.
 */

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
 * The handle a streaming run returns. Kept open because the engine's own
 * recognition object travels with it and is stopped on teardown.
 */
export interface StreamingTranscriptionSession {
  textStream?: ReadableStream<string>
  recognition?: unknown
  [extra: string]: unknown
}

/**
 * The embedding worker, as the memory index uses it: persist a snapshot, index
 * documents, search by text, and read back documents plus raw vector/keyword hits.
 * Payload types are `any` because their real types are the engine's.
 */
export interface EmbeddingSearchWorker {
  init: (snapshot?: any) => Promise<unknown>
  persist: () => Promise<unknown>
  index: (documents: any[]) => Promise<unknown>
  remove: (id: string) => Promise<void>
  search: (
    query: string,
    limit: number,
    characterId?: string,
    temporalHooks?: any[],
    signal?: AbortSignal,
    queryVector?: any,
  ) => Promise<{
    documents: any[]
    queryVector?: any
    vectorHits: any[]
    keywordHits: any[]
  }>
}

/** What an embedding engine reports while it loads or indexes. Opaque: forwarded as-is. */
export type EmbeddingStatusUpdate = Record<string, any>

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

  /**
   * Streaming transports for providers that keep their own socket, keyed by
   * provider id. Checked by the hearing store before the xsai generation path.
   */
  streamTranscriptionExecutors?: Readonly<Record<string, (options: any) => any>>
}

let capabilities: InferenceHostCapabilities = {}

/**
 * Install the capabilities this app supplies. Merges with what is already there;
 * a second call wins on any key it sets.
 */
export function configureInferenceHost(next: InferenceHostCapabilities): void {
  capabilities = { ...capabilities, ...next }
}

/** What the app has supplied so far. Empty before configuration. */
export function getInferenceHostCapabilities(): Readonly<InferenceHostCapabilities> {
  return capabilities
}

/**
 * One capability, guaranteed present. Throws when the app did not configure it,
 * rather than returning `undefined` and letting a caller silently do nothing.
 */
export function requireInferenceHostCapability<K extends keyof InferenceHostCapabilities>(
  key: K,
): NonNullable<InferenceHostCapabilities[K]> {
  const capability = capabilities[key]
  if (!capability) {
    throw new Error(
      `[inference] The app supplied no "${key}" capability. `
      + 'Configure it in the composition root (`apps/<app>/src/providers.ts`) with `configureInferenceHost`.',
    )
  }
  return capability as NonNullable<InferenceHostCapabilities[K]>
}

/** Drop every capability. For tests. */
export function resetInferenceHostCapabilities(): void {
  capabilities = {}
}
