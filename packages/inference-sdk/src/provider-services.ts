/**
 * Roles a provider declares in `provides` for paths that are not plain
 * request/response. `tasks` filter pickers; a service selects a code path.
 * A service no code reads is inert.
 *
 * ```ts
 * provides: [PROVIDER_SERVICES.silentSpeech]
 * providerProvides(providerId, PROVIDER_SERVICES.silentSpeech)
 * ```
 */

export const PROVIDER_SERVICES = {
  /** Speech requests resolve to silence; playback, pacing and captions skip it. */
  silentSpeech: 'silent-speech',
  /** A virtual entry: names another speech provider plus effects, synthesises nothing. */
  virtualVoiceProfiles: 'virtual-voice-profiles',
  /** The chat layer combines system messages into one before sending. */
  singleSystemMessage: 'single-system-message',
  /** The platform downloads weights itself; selecting a model prefetches via the native bridge. */
  nativeModelDownload: 'native-model-download',
  /** The engine answers `stateDelta` for turn salience while resident. */
  salienceProbe: 'salience-probe',
  /** The engine normalises text itself, so the app sends the text as written. */
  ownTextPreprocessing: 'own-text-preprocessing',
  /** The provider holds a bidirectional audio session the app speaks over directly. */
  liveAudioSession: 'live-audio-session',
  /** The provider can be configured from an account the app already holds a session for. */
  connectedAccount: 'connected-account',
  /** Pitch is applied by re-timing playback, because synthesis takes no pitch parameter. */
  playbackRatePitch: 'playback-rate-pitch',
  /** The provider accepts an arbitrary OpenAI-compatible endpoint for a whole class of vendors. */
  genericOpenAiEndpoint: 'generic-openai-endpoint',
  /** The browser itself implements this provider: no weights, no endpoint, no setup. */
  browserSpeech: 'browser-speech',
} as const

/** A declared service. Unknown strings are allowed and inert. */
export type ProviderService = typeof PROVIDER_SERVICES[keyof typeof PROVIDER_SERVICES] | (string & {})
