import type { AudioRecorderController, AudioRecorderOptions } from '@proj-airi/multimodal-sdk'
import type { MaybeRefOrGetter } from 'vue'

import { getAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'
import { ref, shallowRef } from 'vue'

function createUnavailableAudioRecorder(): AudioRecorderController {
  return {
    recording: shallowRef<Blob>(),
    isRecording: ref(false),
    async startRecord() {},
    async stopRecord() { return undefined },
    onStopRecord: () => () => {},
    async dispose() {},
  }
}

/** Application-facing recorder interface; the runtime loader supplies its WebAudio implementation. */
export function useAudioRecorder(
  media: MaybeRefOrGetter<MediaStream | undefined>,
  options?: AudioRecorderOptions,
) {
  let runtime
  try {
    runtime = getAudioCaptureRuntime()
  }
  catch {
    return createUnavailableAudioRecorder()
  }
  return runtime.useAudioRecorder(media, options)
}
