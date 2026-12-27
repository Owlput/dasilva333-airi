import type {
  AudioHostClientEndReason,
  SpeechAnalysisFrame,
} from '@proj-airi/multimodal-sdk'
import type { PlatformEnumeration, SdkEnumerationEntry } from '@proj-airi/platform'

import { errorMessageFrom } from '@moeru/std'
import {
  AUDIO_HOST_SDK_IDENTITY,
  audioHostDeclarationSupports,
  createAudioHostClient,
} from '@proj-airi/multimodal-sdk'

import { getRendererPlatformHost } from '../platform-host'

const PLAYBACK_SPEECH_REQUEST = {
  sourceClass: 'playback',
  analysisKind: 'speech',
} as const

export interface RequestedPlaybackSpeechAnalysis {
  readonly targetInstanceId: string
  readonly sessionId: string
  readonly generation: number
  readonly leaseDurationMs: number
  subscribe: (handler: (frame: SpeechAnalysisFrame) => void) => () => void
  onEnd: (listener: (reason: AudioHostClientEndReason) => void) => () => void
  release: () => Promise<void>
}

export type PlaybackSpeechAnalysisRequestResult
  = | { readonly outcome: 'accepted', readonly session: RequestedPlaybackSpeechAnalysis }
    | { readonly outcome: 'refused' | 'unavailable' | 'failed' | 'unknown', readonly reason: string }

/** Host SDK entries a consumer may ask. Discovery alone grants no authority. */
export function findPlaybackSpeechAudioHosts(enumeration: PlatformEnumeration): SdkEnumerationEntry[] {
  return enumeration.sdks.filter(entry =>
    entry.identity === AUDIO_HOST_SDK_IDENTITY
    && entry.state === 'Active'
    && audioHostDeclarationSupports(entry.declaration, PLAYBACK_SPEECH_REQUEST),
  )
}

/**
 * Ask the playback-owning window to run speech analysis locally and give this window
 * observation frames for that session. Only derived frames cross the window boundary.
 */
export async function requestPlaybackSpeechAnalysis(options: {
  readonly targetInstanceId?: string
} = {}): Promise<PlaybackSpeechAnalysisRequestResult> {
  const platformPromise = getRendererPlatformHost()
  if (!platformPromise)
    return { outcome: 'unavailable', reason: 'The desktop platform is not available in this window.' }

  let platform
  try {
    platform = await platformPromise
  }
  catch (error) {
    return { outcome: 'failed', reason: errorMessageFrom(error) ?? String(error) }
  }
  if (!platform)
    return { outcome: 'unavailable', reason: 'The desktop platform is not available in this window.' }

  let enumeration: PlatformEnumeration
  try {
    enumeration = await platform.enumerate()
  }
  catch (error) {
    return { outcome: 'failed', reason: errorMessageFrom(error) ?? String(error) }
  }

  const candidates = findPlaybackSpeechAudioHosts(enumeration)
  const target = options.targetInstanceId
    ? candidates.find(entry => entry.platformInstanceId === options.targetInstanceId)
    : candidates[0]
  if (!target)
    return { outcome: 'unavailable', reason: 'No window is offering playback speech analysis.' }

  const request = await platform.requestCommunication({
    platformInstanceId: target.platformInstanceId,
    sdkIdentity: target.identity,
  })
  if (request.outcome !== 'granted')
    return { outcome: request.outcome, reason: request.reason }

  const grant = request.grant
  const client = createAudioHostClient({ exchange: bytes => grant.exchange(bytes) })
  const result = await client.request(PLAYBACK_SPEECH_REQUEST)
  if (result.outcome !== 'accepted') {
    await grant.withdraw().catch(() => {})
    return result
  }

  const endListeners = new Set<(reason: AudioHostClientEndReason) => void>()
  let ended = false
  let endReason: AudioHostClientEndReason | undefined
  let withdrawal: Promise<void> | undefined

  function withdrawOnce(): Promise<void> {
    return withdrawal ??= grant.withdraw().then(() => {}).catch(() => {})
  }

  function finish(reason: AudioHostClientEndReason): void {
    if (ended)
      return
    ended = true
    endReason = reason
    void withdrawOnce()
    for (const listener of [...endListeners]) {
      try {
        listener(reason)
      }
      catch {
        // One observer must not stop the other observers from being told.
      }
    }
    endListeners.clear()
  }

  result.session.subscribeEnd(finish)

  return {
    outcome: 'accepted',
    session: {
      targetInstanceId: target.platformInstanceId,
      sessionId: result.session.sessionId,
      generation: result.session.generation,
      leaseDurationMs: result.session.leaseDurationMs,
      subscribe(handler) {
        return ended ? () => {} : result.session.subscribeFrames(handler)
      },
      onEnd(listener) {
        if (ended) {
          listener(endReason ?? 'unknown')
          return () => {}
        }
        endListeners.add(listener)
        return () => {
          endListeners.delete(listener)
        }
      },
      async release() {
        try {
          await client.dispose()
        }
        finally {
          if (!ended)
            finish('released')
          await withdrawOnce()
        }
      },
    },
  }
}
