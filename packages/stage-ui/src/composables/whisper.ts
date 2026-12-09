import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'

import type { WhisperEvent } from '../libs/inference'

import { errorMessageFrom, merge } from '@moeru/std'
import { onUnmounted, ref } from 'vue'

import { createWhisperProvider, settle, unwrapContractResult } from '../libs/inference'

export interface UseWhisperOptions {
  onLoading: (message: string) => void
  onProgress: (payload: ProgressPayload) => void
  onReady: () => void
  onStart: () => void
  onUpdate: (tps: number) => void
  onComplete: (output: string) => void
  onError: (message: string) => void
}

export function useWhisper(url: string, options?: Partial<UseWhisperOptions>) {
  const opts = merge<UseWhisperOptions>({
    onLoading: () => {},
    onProgress: () => {},
    onReady: () => {},
    onStart: () => {},
    onUpdate: () => {},
    onComplete: () => {},
    onError: () => {},
  }, options)

  const engine = createWhisperProvider(url)

  const status = ref<'loading' | 'ready' | null>(null)
  const loadingMessage = ref('')
  const loadingProgress = ref<ProgressPayload[]>([])
  const transcribing = ref(false)
  const tps = ref<number>(0)
  const result = ref('')

  // Subscribe to unified protocol events for streaming UI updates
  engine.onMessage((e: WhisperEvent) => {
    switch (e.type) {
      case 'progress': {
        const payload = e.payload
        if (payload.phase === 'download' || payload.phase === 'compile' || payload.phase === 'warmup') {
          status.value = 'loading'
          loadingMessage.value = payload.message ?? ''
          opts.onLoading?.(payload.message ?? '')

          if (payload.phase === 'download' && payload.file) {
            // Update or add file progress
            const existing = loadingProgress.value.findIndex(p => p.file === payload.file)
            if (existing >= 0) {
              loadingProgress.value[existing] = payload
            }
            else {
              loadingProgress.value.push(payload)
            }
          }
          opts.onProgress?.(payload)
        }
        else if (payload.phase === 'inference') {
          // Streaming transcription updates
          const extra = payload as any
          if (extra.tps != null) {
            tps.value = extra.tps
            opts.onUpdate?.(extra.tps)
          }
        }
        break
      }

      case 'model-ready':
        status.value = 'ready'
        loadingProgress.value = []
        opts.onReady?.()
        break

      case 'inference-result':
        transcribing.value = false
        result.value = e.output?.text?.[0] ?? ''
        // eslint-disable-next-line no-console
        console.debug('Whisper result:', result.value)
        opts.onComplete?.(result.value)
        break

      case 'error':
        opts.onError?.(e.payload.message)
        break
    }
  })

  onUnmounted(() => {
    engine.terminate()
  })

  return {
    transcribe: (input: { audio?: string, audioFloat32?: Float32Array, language: string }) => {
      transcribing.value = true
      opts.onStart?.()
      // The success path ends via the `inference-result` event above, so the stream
      // is read only so a failure reaches the UI. A rejected stream is the
      // contract's one failure path, so there is no `ok` to branch on here.
      void settle(engine.invoke({
        audio: input.audio,
        audioFloat32: input.audioFloat32,
        language: input.language,
      })).catch((error) => {
        transcribing.value = false
        opts.onError?.(errorMessageFrom(error) ?? 'Whisper transcription failed')
      })
    },
    status,
    loadingMessage,
    loadingProgress,
    transcribing,
    tps,
    result,
    load: async () => unwrapContractResult(await engine.activate()),
    terminate: () => engine.terminate(),
  }
}
