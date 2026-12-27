import type { AudioHostBackend, AudioHostStartResult, SpeechAnalysisOptions, SpeechAnalysisSession } from '@proj-airi/multimodal-sdk'

import { getSpeechAnalysisRuntime } from '@proj-airi/multimodal-sdk'

export const PLAYBACK_SPEECH_ANALYSIS_OPTIONS: SpeechAnalysisOptions = {
  mouthUpdateIntervalMs: 50,
  mouthLerpWindowMs: 50,
  frameIntervalMs: 33,
}

interface RequestedAnalysis {
  connectSource: (source: AudioNode) => void
  close: () => Promise<void>
}

interface RegisteredPlaybackAudioHost {
  readonly audioContext: AudioContext
  readonly currentSources: () => readonly AudioNode[]
  readonly sessions: Set<RequestedAnalysis>
  disposed: boolean
}

let activeHost: RegisteredPlaybackAudioHost | undefined

function disposeHost(host: RegisteredPlaybackAudioHost): void {
  host.disposed = true
  if (activeHost === host)
    activeHost = undefined
  for (const session of [...host.sessions]) {
    host.sessions.delete(session)
    void session.close()
  }
}

/**
 * Make this window the local owner of its playback audio graph. It does not open a
 * device: request-created sessions attach analyzers to the sources this window plays.
 */
export function registerPlaybackAudioHost(options: {
  readonly audioContext: AudioContext
  readonly currentSources: () => readonly AudioNode[]
}): () => void {
  if (activeHost)
    disposeHost(activeHost)

  const host: RegisteredPlaybackAudioHost = {
    audioContext: options.audioContext,
    currentSources: options.currentSources,
    sessions: new Set(),
    disposed: false,
  }
  activeHost = host
  return () => {
    if (activeHost === host)
      disposeHost(host)
  }
}

/** Feed a playback source to the analyzers created for accepted requests. */
export function connectPlaybackAudioSource(source: AudioNode): void {
  for (const session of activeHost?.sessions ?? [])
    session.connectSource(source)
}

/**
 * The audio-host backend for a playback owner. It starts another analyzer over the
 * same local graph; source samples never leave this window.
 */
export function createPlaybackAudioHostBackend(): AudioHostBackend {
  return {
    async start(request, context): Promise<AudioHostStartResult> {
      if (request.sourceClass !== 'playback' || request.analysisKind !== 'speech')
        return { outcome: 'refused', reason: 'unsupported' }

      const host = activeHost
      if (!host || host.disposed)
        return { outcome: 'refused', reason: 'unavailable' }

      let analyzer: SpeechAnalysisSession
      try {
        analyzer = await getSpeechAnalysisRuntime().create({
          audioContext: host.audioContext,
          options: PLAYBACK_SPEECH_ANALYSIS_OPTIONS,
        })
      }
      catch {
        return { outcome: 'refused', reason: 'failed' }
      }

      if (activeHost !== host || host.disposed) {
        await analyzer.close()
        return { outcome: 'refused', reason: 'unavailable' }
      }

      let closed = false
      let closing: Promise<void> | undefined
      const unsubscribe = analyzer.subscribe(frame => context.publishFrame(frame))

      const requested: RequestedAnalysis = {
        connectSource: (source) => {
          if (!closed)
            analyzer.connectSource(source)
        },
        close: () => {
          if (closing)
            return closing
          closed = true
          host.sessions.delete(requested)
          closing = (async () => {
            try {
              await analyzer.close()
            }
            finally {
              unsubscribe()
            }
          })()
          return closing
        },
      }

      host.sessions.add(requested)
      for (const source of host.currentSources())
        requested.connectSource(source)

      return { outcome: 'started', session: requested }
    },
  }
}
