import type { SpeechAnalysisFrame, SpeechAnalysisRuntime, SpeechAnalysisSession } from '@proj-airi/multimodal-sdk'
import type { Profile } from 'wlipsync'

import { createWLipSyncNode } from 'wlipsync'

import speechAnalysisProfile from './speech-analysis-profile.json' with { type: 'json' }

const RAW_KEYS = ['A', 'E', 'I', 'O', 'U', 'S'] as const
const RAW_TO_VOWEL: Record<typeof RAW_KEYS[number], string> = {
  A: 'A',
  E: 'E',
  I: 'I',
  O: 'O',
  U: 'U',
  // The old lip-sync mapper treats S as a small closed mouth rather than a viseme.
  S: 'I',
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

export function createSpeechAnalysisRuntime(): SpeechAnalysisRuntime {
  return {
    async create({ audioContext, options = {} }): Promise<SpeechAnalysisSession> {
      if (!audioContext.audioWorklet)
        throw new Error('Speech analysis requires WebAudio AudioWorklet support.')

      const node = await createWLipSyncNode(audioContext, speechAnalysisProfile as Profile)
      const analyser = audioContext.createAnalyser()
      analyser.fftSize = 1024
      const samples = new Float32Array(analyser.fftSize)
      const cap = options.cap ?? 0.7
      const volumeScale = options.volumeScale ?? 0.9
      const volumeExponent = options.volumeExponent ?? 0.7
      const mouthUpdateIntervalMs = options.mouthUpdateIntervalMs ?? 50
      const mouthLerpWindowMs = options.mouthLerpWindowMs ?? 50
      const frameIntervalMs = options.frameIntervalMs ?? 33

      const handlers = new Set<(frame: SpeechAnalysisFrame) => void>()
      const connected = new Set<AudioNode>()
      let closed = false

      const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
      const initialTimestamp = now()

      const vowelWeights = (): Record<string, number> => {
        const projected: Record<string, number> = { A: 0, E: 0, I: 0, O: 0, U: 0 }
        const amp = Math.min((node.volume ?? 0) * volumeScale, 1) ** volumeExponent
        for (const raw of RAW_KEYS) {
          const vowel = RAW_TO_VOWEL[raw]
          const rawValue = node.weights?.[raw] ?? 0
          projected[vowel] = Math.max(projected[vowel] ?? 0, Math.min(cap, rawValue * amp))
        }
        return projected
      }

      const computeMouthOpen = (): number => {
        const weights = Object.values(vowelWeights())
        return weights.length ? Math.max(...weights) : 0
      }

      const currentRms = (): number => {
        analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (const sample of samples)
          sum += sample * sample
        return clamp01(Math.sqrt(sum / samples.length))
      }

      let lastRawMouthOpen = computeMouthOpen()
      let lastRawUpdateMs = initialTimestamp
      let smoothedMouthOpen = lastRawMouthOpen
      let lastSmoothedMs = initialTimestamp

      const mouthOpen = (): number => {
        const timestamp = now()
        if (lastRawUpdateMs === 0 || mouthUpdateIntervalMs <= 0 || timestamp - lastRawUpdateMs >= mouthUpdateIntervalMs) {
          lastRawMouthOpen = computeMouthOpen()
          lastRawUpdateMs = timestamp
        }
        if (lastSmoothedMs === 0 || mouthLerpWindowMs <= 0) {
          smoothedMouthOpen = lastRawMouthOpen
          lastSmoothedMs = timestamp
          return smoothedMouthOpen
        }
        const alpha = Math.min(1, (timestamp - lastSmoothedMs) / mouthLerpWindowMs)
        smoothedMouthOpen += (lastRawMouthOpen - smoothedMouthOpen) * alpha
        lastSmoothedMs = timestamp
        return smoothedMouthOpen
      }

      const nextFrame = (): SpeechAnalysisFrame => {
        const weights = vowelWeights()
        const loudest = Object.entries(weights).sort(([, left], [, right]) => right - left)[0]
        const frame: SpeechAnalysisFrame = {
          at: now(),
          rms: currentRms(),
          mouthOpen: clamp01(mouthOpen()),
        }
        if (loudest && loudest[1] > 0.01)
          frame.viseme = loudest[0]
        return frame
      }

      const publish = (frame: SpeechAnalysisFrame) => {
        for (const handler of [...handlers]) {
          try {
            handler(frame)
          }
          catch {
            // One subscriber must not stop the analyzer or the other subscribers.
          }
        }
      }

      const timer = setInterval(() => {
        if (!closed)
          publish(nextFrame())
      }, frameIntervalMs)

      return {
        connectSource(source) {
          if (closed)
            return
          try {
            source.connect(node)
            source.connect(analyser)
            connected.add(source)
          }
          catch (error) {
            console.error('[multimodal-speech-analysis] failed to connect an audio source', error)
          }
        },
        subscribe(handler) {
          handlers.add(handler)
          return () => {
            handlers.delete(handler)
          }
        },
        async close() {
          if (closed)
            return
          closed = true
          clearInterval(timer)
          publish({ at: now(), rms: 0, mouthOpen: 0 })
          handlers.clear()
          for (const source of connected) {
            try {
              source.disconnect(node)
              source.disconnect(analyser)
            }
            catch {}
          }
          connected.clear()
          try {
            analyser.disconnect()
          }
          catch {}
          try {
            node.disconnect()
          }
          catch {}
        },
      }
    },
  }
}
