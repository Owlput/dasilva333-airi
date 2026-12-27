/**
 * The audio-host side of the two-tab Live2D test.
 *
 * This is a real document in a second same-origin tab: it owns its own AudioContext
 * and speech analyzer, registers the playback audio-host SDK on the web platform,
 * and never hands an AudioNode, MediaStream or PCM buffer to the model tab. The
 * only thing the other tab can pull is the latest derived speech frame through its
 * caller-scoped platform grant.
 */
import type { AudioHostBackend } from '@proj-airi/multimodal-sdk'
import type { PlatformInstance } from '@proj-airi/platform'

import { errorMessageFrom } from '@moeru/std'
import { createSpeechAnalysisRuntime } from '@proj-airi/multimodal-audio-capture'
import {
  createAudioHostSdkDefinition,
  getSpeechAnalysisRuntime,
  registerSpeechAnalysisRuntime,
} from '@proj-airi/multimodal-sdk'

import voiceClipUrl from '../../../stage-ui/src/assets/voices/airi_lupin.wav?url'

import { startDiscoveredWebPlatform } from './web-platform-tab'

type AudioHostTabStatus = 'idle' | 'starting' | 'running' | 'failed' | 'stopped'

interface AudioHostTabSnapshot {
  status: AudioHostTabStatus
  error: string | null
  instanceId: string | null
  role: string | null
  masterInstanceId: string | null
  audioContextState: AudioContextState | null
  clipDurationSeconds: number | null
}

interface AudioHostTab {
  start: () => Promise<void>
  snapshot: () => AudioHostTabSnapshot
  stop: () => Promise<void>
}

const state: AudioHostTabSnapshot = {
  status: 'idle',
  error: null,
  instanceId: null,
  role: null,
  masterInstanceId: null,
  audioContextState: null,
  clipDurationSeconds: null,
}

let startPromise: Promise<void> | undefined
let platform: PlatformInstance | undefined
let audioContext: AudioContext | undefined
let playbackSource: AudioBufferSourceNode | undefined
let unregisterSpeechRuntime: (() => void) | undefined

/**
 * A host-window backend through the SDK's own audio-host interfaces. The
 * production playback backend is an app concern; this test supplies the same
 * `AudioHostBackend` contract around the registered speech-analysis runtime.
 */
function createPlaybackAnalysisBackend(): AudioHostBackend {
  return {
    async start(request, context) {
      if (request.sourceClass !== 'playback' || request.analysisKind !== 'speech')
        return { outcome: 'refused', reason: 'unsupported' }
      if (!audioContext || !playbackSource)
        return { outcome: 'refused', reason: 'unavailable' }

      let analyzer
      try {
        analyzer = await getSpeechAnalysisRuntime().create({
          audioContext,
          options: {
            mouthUpdateIntervalMs: 50,
            mouthLerpWindowMs: 50,
            frameIntervalMs: 33,
          },
        })
      }
      catch {
        return { outcome: 'refused', reason: 'failed' }
      }

      const unsubscribe = analyzer.subscribe(frame => context.publishFrame(frame))
      analyzer.connectSource(playbackSource)

      let closing: Promise<void> | undefined
      return {
        outcome: 'started',
        session: {
          close: () => {
            closing ??= (async () => {
              try {
                await analyzer.close()
              }
              finally {
                unsubscribe()
              }
            })()
            return closing
          },
        },
      }
    },
  }
}

async function start(): Promise<void> {
  if (startPromise)
    return startPromise

  startPromise = (async () => {
    state.status = 'starting'
    try {
      // These are the production runtime registrations the stage performs after its
      // multimodal plugin hand-off; the test page boots no application shell.
      unregisterSpeechRuntime = registerSpeechAnalysisRuntime(createSpeechAnalysisRuntime())

      const context = new AudioContext()
      audioContext = context
      state.audioContextState = context.state
      await context.resume()
      state.audioContextState = context.state

      const response = await fetch(voiceClipUrl)
      if (!response.ok)
        throw new Error(`The voice clip failed to load: HTTP ${response.status}`)
      const buffer = await context.decodeAudioData(await response.arrayBuffer())
      state.clipDurationSeconds = buffer.duration

      // A looped playback source is this window's local audio graph. Analysis is
      // attached to that node here, not in the Live2D tab.
      const source = context.createBufferSource()
      source.buffer = buffer
      source.loop = true
      source.connect(context.destination)
      source.start()
      playbackSource = source

      const instance = await startDiscoveredWebPlatform([
        createAudioHostSdkDefinition({
          backend: createPlaybackAnalysisBackend(),
        }),
      ])
      platform = instance

      state.instanceId = instance.instanceId
      state.role = instance.role
      state.masterInstanceId = instance.masterInstanceId
      state.status = 'running'
      console.info(`[live2d-audio-host-tab] playback speech host is ${instance.instanceId} (${instance.role})`)
    }
    catch (error) {
      state.status = 'failed'
      state.error = errorMessageFrom(error) ?? String(error)
      console.error('[live2d-audio-host-tab] start failed', error)
    }
  })()

  return startPromise
}

async function stop(): Promise<void> {
  try {
    await platform?.stop()
  }
  catch {}
  try {
    playbackSource?.stop()
    playbackSource?.disconnect()
  }
  catch {}
  try {
    await audioContext?.close()
  }
  catch {}
  try {
    unregisterSpeechRuntime?.()
  }
  catch {}
  state.audioContextState = audioContext?.state ?? null
  state.status = 'stopped'
}

const tab: AudioHostTab = {
  start,
  snapshot: () => ({ ...state }),
  stop,
}

Object.assign(window, { __live2dAudioHostTab: tab })

document.querySelector<HTMLButtonElement>('#start-live2d-audio-host')?.addEventListener('click', () => {
  void start()
})
