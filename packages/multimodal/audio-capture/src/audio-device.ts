import type { AudioDeviceController, LiveMediaStreamCapture } from '@proj-airi/multimodal-sdk'

import { getBrowserCaptureRuntime, openLiveMediaStream } from '@proj-airi/multimodal-sdk'
import { useDevicesList } from '@vueuse/core'
import { computed, getCurrentScope, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'

export function useAudioDevice(requestPermission: boolean = false): AudioDeviceController {
  const {
    audioInputs,
    audioOutputs,
    devices: listedDevices,
  } = useDevicesList({
    constraints: { audio: true },
    requestPermissions: false,
  })

  const selectedAudioInput = ref<string>('')
  const selectedAudioOutput = ref<string>('')

  function findBestDevice(inputs: MediaDeviceInfo[]) {
    if (inputs.length === 0)
      return ''

    // 1. Look for "Microphone Array" that is NOT "Communications" (User's specific preference)
    const arrayMic = inputs.find(d => d.label.toLowerCase().includes('microphone array') && !d.label.toLowerCase().includes('communications'))
    if (arrayMic)
      return arrayMic.deviceId

    // 2. Fallback to any "Microphone Array"
    const anyArrayMic = inputs.find(d => d.label.toLowerCase().includes('microphone array'))
    if (anyArrayMic)
      return anyArrayMic.deviceId

    // 3. Look for "default"
    const defaultMic = inputs.find(d => d.deviceId === 'default')
    if (defaultMic)
      return defaultMic.deviceId

    // 4. Fallback to first available
    return inputs[0].deviceId
  }

  const selectedAudioInputLabel = computed(() => {
    const device = audioInputs.value.find(d => d.deviceId === selectedAudioInput.value)
    return device?.label || 'Unknown Device'
  })

  const selectedAudioOutputLabel = computed(() => {
    if (!selectedAudioOutput.value)
      return 'Default Output Device'
    const device = audioOutputs.value.find(d => d.deviceId === selectedAudioOutput.value)
    return device?.label || selectedAudioOutput.value || 'Default Output Device'
  })

  const deviceConstraints = computed<MediaStreamConstraints>(() => ({
    audio: {
      deviceId: selectedAudioInput.value
        ? { exact: selectedAudioInput.value }
        : undefined,
      autoGainControl: true,
      echoCancellation: true,
      noiseSuppression: true,
    },
  }))

  const stream = shallowRef<MediaStream>()
  let activeCapture: LiveMediaStreamCapture | undefined
  let starting: Promise<MediaStream | undefined> | undefined
  let startGeneration = 0

  function startStream(): Promise<MediaStream | undefined> {
    if (stream.value)
      return Promise.resolve(stream.value)
    if (starting)
      return starting

    const generation = ++startGeneration
    const pending: Promise<MediaStream | undefined> = (async () => {
      try {
        const capture = await openLiveMediaStream(getBrowserCaptureRuntime().microphoneSource({
          id: 'microphone:audio-device',
          constraints: deviceConstraints.value.audio,
        }))
        if (generation !== startGeneration) {
          await capture.stop()
          return undefined
        }
        activeCapture = capture
        stream.value = capture.stream
        void capture.outcome.then(() => {
          if (activeCapture === capture) {
            activeCapture = undefined
            stream.value = undefined
          }
        })
        return capture.stream
      }
      finally {
        if (generation === startGeneration)
          starting = undefined
      }
    })()
    starting = pending
    return pending
  }

  function stopStream() {
    startGeneration++
    starting = undefined
    const capture = activeCapture
    activeCapture = undefined
    stream.value = undefined
    if (capture)
      void capture.stop().catch(error => console.error('[Audio Store] Failed to stop microphone:', error))
  }

  watch(audioInputs, (newInputs) => {
    const isCommunications = selectedAudioInputLabel.value.toLowerCase().includes('communications')
    const needsBest = !selectedAudioInput.value || selectedAudioInput.value === 'default' || isCommunications

    if (needsBest && newInputs.length > 0) {
      const best = findBestDevice(newInputs)
      if (best && best !== selectedAudioInput.value) {
        console.info('[Audio Store] Switching away from Communications/Default device to:', best)
        selectedAudioInput.value = best
      }
    }
  }, { immediate: true })

  watch(deviceConstraints, async () => {
    if (!stream.value)
      return
    stopStream()
    try {
      await startStream()
    }
    catch (error) {
      console.error('[Audio Store] Failed to restart microphone:', error)
    }
  }, { deep: true })

  async function askPermission() {
    try {
      // Permission is requested by opening a real SDK source, not by a direct getUserMedia call.
      const capture = await openLiveMediaStream(getBrowserCaptureRuntime().microphoneSource({
        id: 'microphone:audio-device:permission',
        constraints: deviceConstraints.value.audio,
      }))
      await capture.stop()
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices)
        listedDevices.value = await navigator.mediaDevices.enumerateDevices()
      await nextTick()
      if (audioInputs.value.length > 0 && !selectedAudioInput.value)
        selectedAudioInput.value = findBestDevice(audioInputs.value)
    }
    catch (error) {
      console.error('Error ensuring permissions:', error)
      throw error
    }
  }

  if (getCurrentScope())
    onScopeDispose(stopStream)

  if (requestPermission)
    void askPermission().catch(error => console.error('Error ensuring permissions:', error))

  return {
    available: true,
    audioInputs,
    audioOutputs,
    selectedAudioInput,
    selectedAudioInputLabel,
    selectedAudioOutput,
    selectedAudioOutputLabel,
    stream,
    deviceConstraints,

    askPermission,
    startStream,
    stopStream,
  }
}
