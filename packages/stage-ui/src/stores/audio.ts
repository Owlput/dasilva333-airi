import type { AudioSinkTarget } from '@proj-airi/multimodal-sdk'

import { getAudioSourcesAndSinks } from '@proj-airi/multimodal-sdk'
import { defineStore } from 'pinia'
import { getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'

import { enableIOSPlayback } from '../utils/ios-audio-unmute'

function calculateVolumeWithLinearNormalize(analyser: AnalyserNode) {
  const dataBuffer = new Uint8Array(analyser.frequencyBinCount)
  analyser.getByteFrequencyData(dataBuffer)

  const volumeVector: Array<number> = []
  for (let i = 0; i < 700; i += 80)
    volumeVector.push(dataBuffer[i])

  const volumeSum = dataBuffer
    // The volume changes flatten-ly, while the volume is often low, therefore we need to amplify it.
    // Applying a power function to amplify the volume is helpful, for example:
    // v ** 1.2 will amplify the volume by 1.2 times
    .map(v => v ** 1.2)
    // Scale up the volume values to make them more distinguishable
    .map(v => v * 1.2)
    .reduce((acc, cur) => acc + cur, 0)

  return (volumeSum / dataBuffer.length / 100)
}

function calculateVolumeWithMinMaxNormalize(analyser: AnalyserNode) {
  const dataBuffer = new Uint8Array(analyser.frequencyBinCount)
  analyser.getByteFrequencyData(dataBuffer)

  const volumeVector: Array<number> = []
  for (let i = 0; i < 700; i += 80)
    volumeVector.push(dataBuffer[i])

  // The volume changes flatten-ly, while the volume is often low, therefore we need to amplify it.
  // We can apply a power function to amplify the volume, for example
  // v ** 1.2 will amplify the volume by 1.2 times
  const amplifiedVolumeVector = dataBuffer.map(v => v ** 1.5)

  // Normalize the amplified values using Min-Max scaling
  const min = Math.min(...amplifiedVolumeVector)
  const max = Math.max(...amplifiedVolumeVector)
  const range = max - min

  let normalizedVolumeVector
  if (range === 0) {
    // If range is zero, all values are the same, so normalization is not needed
    normalizedVolumeVector = amplifiedVolumeVector.map(() => 0) // or any default value
  }
  else {
    normalizedVolumeVector = amplifiedVolumeVector.map(v => (v - min) / range)
  }

  // Aggregate the volume values
  const volumeSum = normalizedVolumeVector.reduce((acc, cur) => acc + cur, 0)

  // Average the volume values
  return volumeSum / dataBuffer.length
}

function calculateVolume(analyser: AnalyserNode, mode: 'linear' | 'minmax' = 'linear') {
  switch (mode) {
    case 'linear':
      return calculateVolumeWithLinearNormalize(analyser)
    case 'minmax':
      return calculateVolumeWithMinMaxNormalize(analyser)
  }
}

export const useAudioContext = defineStore('audio-context', () => {
  const audioContext = shallowRef<AudioContext>(new AudioContext())
  const audioSourcesAndSinks = getAudioSourcesAndSinks()

  const sinkTarget: AudioSinkTarget = {
    setSinkId: (sinkId) => {
      const context = audioContext.value as AudioContext & { setSinkId?: (sinkId: string) => Promise<void> }
      if (typeof context.setSinkId !== 'function')
        return Promise.resolve()
      return context.setSinkId(sinkId || '')
    },
  }

  // Restore the saved output before binding so a page without the settings
  // store still starts with the user's selected sink.
  if (typeof localStorage !== 'undefined') {
    try {
      const savedSink = localStorage.getItem('settings/audio/output')
      const parsed = savedSink ? JSON.parse(savedSink) : undefined
      if (typeof parsed === 'string' && parsed)
        audioSourcesAndSinks.selectSink(parsed)
    }
    catch {
      // Ignore JSON parse errors or localStorage access errors.
    }
  }

  const unbindSink = audioSourcesAndSinks.bindSink(sinkTarget)
  if (getCurrentScope())
    onScopeDispose(unbindSink)

  // iOS silent mode workaround: must run from a user gesture.
  // Register a one-time listener so the first interaction unlocks playback.
  function unlockOnInteraction() {
    enableIOSPlayback()
    document.removeEventListener('touchend', unlockOnInteraction, true)
    document.removeEventListener('click', unlockOnInteraction, true)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('touchend', unlockOnInteraction, { capture: true, once: true })
    document.addEventListener('click', unlockOnInteraction, { capture: true, once: true })
  }

  return {
    audioContext,
    calculateVolume,
  }
})

export const useSpeakingStore = defineStore('character-speaking', () => {
  const nowSpeaking = ref(false)

  return {
    nowSpeaking,
  }
})

// Phase 0D: this module manages raw WebAudio allocations (AudioContext, PCM
// nodes, mic streams) that cannot be hot-swapped. Force a clean window reload
// rather than strand native audio handles across re-evaluations. Covers all
// stores in this module. No-op in production.
if (import.meta.hot) {
  import.meta.hot.invalidate('AudioContext HMR hard reload')
}
