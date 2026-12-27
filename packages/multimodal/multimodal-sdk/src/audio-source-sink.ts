import type { AudioCaptureRuntime, LiveMediaStreamCapture } from './runtime'

import { errorMessageFrom } from '@moeru/std'

import { getAudioCaptureRuntime } from './runtime'

export interface AudioSource {
  id: string
  label: string
}

export interface AudioSink {
  id: string
  label: string
}

export interface AudioSourceSinkInventory {
  readonly sources: readonly AudioSource[]
  readonly sinks: readonly AudioSink[]
}

/**
 * Platform operations for audio devices. The SDK manager owns inventory,
 * selection, access, stream lifecycle and sink routing; an adapter only
 * enumerates devices and opens the selected hardware source.
 */
export interface AudioSourceSinkRuntime {
  list: () => Promise<AudioSourceSinkInventory>
  requestAccess: (constraints: MediaTrackConstraints) => Promise<void>
  openSource: (constraints: MediaTrackConstraints) => Promise<LiveMediaStreamCapture>
  watch: (listener: () => void) => () => void
}

export type AudioSourceAccess = 'unknown' | 'granted' | 'denied'

export interface AudioSourceSinkSnapshot extends AudioSourceSinkInventory {
  available: boolean
  selectedSourceId: string
  selectedSourceLabel: string
  selectedSinkId: string
  selectedSinkLabel: string
  stream: MediaStream | undefined
  starting: boolean
  access: AudioSourceAccess
  error: string | undefined
}

/** A playback object that can route to an audio output device. */
export interface AudioSinkTarget {
  setSinkId?: (sinkId: string) => Promise<void>
}

export interface AudioSourcesAndSinks {
  getSnapshot: () => AudioSourceSinkSnapshot
  subscribe: (listener: () => void) => () => void
  refresh: () => Promise<void>
  requestAccess: () => Promise<void>
  selectSource: (sourceId: string) => void
  selectSink: (sinkId: string) => void
  start: () => Promise<MediaStream | undefined>
  stop: () => void
  bindSink: (target: AudioSinkTarget) => () => void
  dispose: () => void
}

function sourceLabel(sources: readonly AudioSource[], sourceId: string): string {
  return sources.find(source => source.id === sourceId)?.label || 'Unknown Device'
}

function sinkLabel(sinks: readonly AudioSink[], sinkId: string): string {
  if (!sinkId)
    return 'Default Output Device'
  return sinks.find(sink => sink.id === sinkId)?.label || sinkId
}

function preferredSource(sources: readonly AudioSource[]): string {
  if (sources.length === 0)
    return ''

  // Prefer an array microphone that is not the low-quality communications endpoint.
  const arrayMicrophone = sources.find(source =>
    source.label.toLowerCase().includes('microphone array')
    && !source.label.toLowerCase().includes('communications'),
  )
  if (arrayMicrophone)
    return arrayMicrophone.id

  const anyArrayMicrophone = sources.find(source => source.label.toLowerCase().includes('microphone array'))
  if (anyArrayMicrophone)
    return anyArrayMicrophone.id

  return sources.find(source => source.id === 'default')?.id ?? sources[0].id
}

function errorMessage(error: unknown): string {
  return errorMessageFrom(error) ?? String(error)
}

function audioConstraints(sourceId: string): MediaTrackConstraints {
  return {
    ...(sourceId ? { deviceId: { exact: sourceId } } : {}),
    autoGainControl: true,
    echoCancellation: true,
    noiseSuppression: true,
  }
}

function readAudioRuntime(): AudioCaptureRuntime | undefined {
  try {
    return getAudioCaptureRuntime()
  }
  catch {
    return undefined
  }
}

export function createAudioSourcesAndSinks(
  resolveRuntime: () => AudioCaptureRuntime | undefined = readAudioRuntime,
): AudioSourcesAndSinks {
  let state: AudioSourceSinkSnapshot = {
    available: false,
    sources: [],
    sinks: [],
    selectedSourceId: '',
    selectedSourceLabel: 'Unknown Device',
    selectedSinkId: '',
    selectedSinkLabel: 'Default Output Device',
    stream: undefined,
    starting: false,
    access: 'unknown',
    error: undefined,
  }
  const listeners = new Set<() => void>()
  const sinkTargets = new Set<AudioSinkTarget>()
  let activeCapture: LiveMediaStreamCapture | undefined
  let starting: Promise<MediaStream | undefined> | undefined
  let startGeneration = 0
  let refreshGeneration = 0
  let watchedRuntime: AudioCaptureRuntime | undefined
  let stopWatching: (() => void) | undefined

  function commit(patch: Partial<AudioSourceSinkSnapshot>): void {
    const next = { ...state, ...patch }
    next.selectedSourceLabel = sourceLabel(next.sources, next.selectedSourceId)
    next.selectedSinkLabel = sinkLabel(next.sinks, next.selectedSinkId)
    state = next
    for (const listener of [...listeners])
      listener()
  }

  function watchRuntime(runtime: AudioCaptureRuntime): void {
    if (watchedRuntime === runtime)
      return
    stopWatching?.()
    watchedRuntime = runtime
    stopWatching = runtime.sourcesAndSinks.watch(() => {
      void refresh()
    })
  }

  function selectedSource(sources: readonly AudioSource[], current: string): string {
    if (sources.length === 0)
      return current
    const currentLabel = sources.find(source => source.id === current)?.label.toLowerCase() ?? ''
    const needsPreference = !sources.some(source => source.id === current)
      || current === 'default'
      || currentLabel.includes('communications')
    return needsPreference ? preferredSource(sources) : current
  }

  async function refresh(): Promise<void> {
    const generation = ++refreshGeneration
    const runtime = resolveRuntime()
    if (!runtime) {
      stop()
      stopWatching?.()
      stopWatching = undefined
      watchedRuntime = undefined
      if (generation === refreshGeneration)
        commit({ available: false, sources: [], sinks: [] })
      return
    }

    try {
      watchRuntime(runtime)
      const inventory = await runtime.sourcesAndSinks.list()
      if (generation !== refreshGeneration)
        return
      const nextSourceId = selectedSource(inventory.sources, state.selectedSourceId)
      const sourceChanged = nextSourceId !== state.selectedSourceId
      commit({
        available: true,
        sources: inventory.sources,
        sinks: inventory.sinks,
        selectedSourceId: nextSourceId,
        error: undefined,
      })
      if (sourceChanged)
        restartActiveSource()
    }
    catch (error) {
      if (generation === refreshGeneration)
        commit({ error: errorMessage(error) })
    }
  }

  function stop(): void {
    startGeneration++
    starting = undefined
    const capture = activeCapture
    activeCapture = undefined
    if (state.stream || state.starting)
      commit({ stream: undefined, starting: false })
    if (capture) {
      void capture.stop().catch((error) => {
        console.error('[Audio Sources and Sinks] Failed to stop microphone:', error)
      })
    }
  }

  function restartActiveSource(): void {
    if (!state.stream && !state.starting)
      return
    stop()
    void start().catch(() => {})
  }

  function selectSource(sourceId: string): void {
    if (sourceId === state.selectedSourceId)
      return
    commit({ selectedSourceId: sourceId, error: undefined })
    restartActiveSource()
  }

  function applySink(target: AudioSinkTarget): void {
    const setSinkId = target.setSinkId
    if (typeof setSinkId !== 'function')
      return
    try {
      void setSinkId.call(target, state.selectedSinkId).catch((error) => {
        console.warn('[Audio Sources and Sinks] Failed to set output sink:', error)
      })
    }
    catch (error) {
      console.warn('[Audio Sources and Sinks] Failed to set output sink:', error)
    }
  }

  function selectSink(sinkId: string): void {
    if (sinkId === state.selectedSinkId)
      return
    commit({ selectedSinkId: sinkId, error: undefined })
    for (const target of sinkTargets)
      applySink(target)
  }

  function bindSink(target: AudioSinkTarget): () => void {
    sinkTargets.add(target)
    applySink(target)
    return () => {
      sinkTargets.delete(target)
    }
  }

  async function requestAccess(): Promise<void> {
    const runtime = resolveRuntime()
    if (!runtime)
      return

    commit({ error: undefined })
    try {
      await runtime.sourcesAndSinks.requestAccess(audioConstraints(state.selectedSourceId))
      commit({ access: 'granted' })
      await refresh()
    }
    catch (error) {
      commit({ access: 'denied', error: errorMessage(error) })
      throw error
    }
  }

  function start(): Promise<MediaStream | undefined> {
    if (state.stream)
      return Promise.resolve(state.stream)
    if (starting)
      return starting

    const runtime = resolveRuntime()
    if (!runtime) {
      commit({ available: false, sources: [], sinks: [], stream: undefined })
      return Promise.resolve(undefined)
    }

    const generation = ++startGeneration
    commit({ starting: true, error: undefined })
    starting = (async () => {
      try {
        const capture = await runtime.sourcesAndSinks.openSource(audioConstraints(state.selectedSourceId))
        if (generation !== startGeneration) {
          await capture.stop()
          return undefined
        }
        activeCapture = capture
        commit({ available: true, stream: capture.stream, starting: false })
        void capture.outcome.then(() => {
          if (activeCapture === capture) {
            activeCapture = undefined
            commit({ stream: undefined })
          }
        })
        return capture.stream
      }
      catch (error) {
        if (generation === startGeneration)
          commit({ starting: false, error: errorMessage(error) })
        throw error
      }
      finally {
        if (generation === startGeneration) {
          starting = undefined
          if (state.starting)
            commit({ starting: false })
        }
      }
    })()
    return starting
  }

  function getSnapshot(): AudioSourceSinkSnapshot {
    return state
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function dispose(): void {
    stop()
    stopWatching?.()
    stopWatching = undefined
    watchedRuntime = undefined
    listeners.clear()
    sinkTargets.clear()
  }

  return {
    getSnapshot,
    subscribe,
    refresh,
    requestAccess,
    selectSource,
    selectSink,
    start,
    stop,
    bindSink,
    dispose,
  }
}

let audioSourcesAndSinks: AudioSourcesAndSinks | undefined

/** The one app-wide audio source/sink manager owned by the SDK. */
export function getAudioSourcesAndSinks(): AudioSourcesAndSinks {
  audioSourcesAndSinks ??= createAudioSourcesAndSinks()
  return audioSourcesAndSinks
}

export function resetAudioSourcesAndSinks(): void {
  audioSourcesAndSinks?.dispose()
  audioSourcesAndSinks = undefined
}
