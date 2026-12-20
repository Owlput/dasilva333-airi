import { getAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'

/**
 * Application-facing audio input interface. Device selection and the SDK
 * capture run are supplied by the runtime loader's audio capture provider.
 */
export function useAudioDevice(requestPermission = false) {
  return getAudioCaptureRuntime().useAudioDevice(requestPermission)
}
