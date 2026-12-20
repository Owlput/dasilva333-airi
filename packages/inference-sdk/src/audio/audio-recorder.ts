import type { AudioRecorderOptions } from '@proj-airi/multimodal-sdk'
import type { MaybeRefOrGetter } from 'vue'

import { getAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'

/** Application-facing recorder interface; the runtime loader supplies its WebAudio implementation. */
export function useAudioRecorder(
  media: MaybeRefOrGetter<MediaStream | undefined>,
  options?: AudioRecorderOptions,
) {
  return getAudioCaptureRuntime().useAudioRecorder(media, options)
}
