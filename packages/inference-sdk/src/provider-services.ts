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
} as const

/** A declared service. Unknown strings are allowed and inert. */
export type ProviderService = typeof PROVIDER_SERVICES[keyof typeof PROVIDER_SERVICES] | (string & {})
