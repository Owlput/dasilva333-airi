import { createAudioHostSdkDefinition } from '@proj-airi/multimodal-sdk'
import { createPlaybackAudioHostBackend } from '@proj-airi/stage-ui/libs/playback-audio-host'

/** The control-strip window's contribution to the desktop RFC 0011 platform. */
export function createRendererAudioHostSdkDefinition() {
  return createAudioHostSdkDefinition({
    backend: createPlaybackAudioHostBackend(),
  })
}
