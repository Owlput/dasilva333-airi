import type { AudioSource } from '@proj-airi/multimodal-sdk'

import { useAudioSourcesAndSinks } from '@proj-airi/stage-shared'
import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { defineStore } from 'pinia'
import { computed, onMounted, watch } from 'vue'

function toMediaDeviceInfo(source: AudioSource, kind: MediaDeviceKind): MediaDeviceInfo {
  return {
    deviceId: source.id,
    groupId: '',
    kind,
    label: source.label,
    toJSON: () => ({}),
  }
}

export const useSettingsAudioDevice = defineStore('settings-audio-devices', () => {
  const {
    available,
    sources,
    sinks,
    selectedSourceId,
    selectedSourceLabel,
    selectedSinkId,
    selectedSinkLabel,
    stream,
    start,
    stop,
    requestAccess,
    bindSink,
  } = useAudioSourcesAndSinks()

  const selectedAudioInputPersist = useLocalStorageManualReset<string>('settings/audio/input', '')
  const selectedAudioInputEnabledPersist = useLocalStorageManualReset<boolean>('settings/audio/input/enabled', false)
  const enabled = computed<boolean>({
    get: () => available.value && selectedAudioInputEnabledPersist.value,
    set: (value) => {
      if (available.value)
        selectedAudioInputEnabledPersist.value = value
    },
  })

  const selectedAudioOutputPersist = useLocalStorageManualReset<string>('settings/audio/output', '')

  let stopPendingAudioInput = false

  async function handleStartStream() {
    if (!available.value)
      return
    stopPendingAudioInput = false
    await start()
    if (stopPendingAudioInput)
      stop()
  }

  function handleStopStream() {
    stopPendingAudioInput = true
    stop()
  }

  watch(selectedAudioInputPersist, (newValue) => {
    if (newValue !== selectedSourceId.value)
      selectedSourceId.value = newValue
  }, { immediate: true })

  watch(selectedSourceId, (newValue) => {
    if (newValue !== selectedAudioInputPersist.value)
      selectedAudioInputPersist.value = newValue
  })

  watch(selectedAudioInputEnabledPersist, (val) => {
    if (val)
      void handleStartStream()
    else
      handleStopStream()
  })

  watch(selectedAudioOutputPersist, (newValue) => {
    if (newValue !== selectedSinkId.value)
      selectedSinkId.value = newValue
  }, { immediate: true })

  watch(selectedSinkId, (newValue) => {
    if (newValue !== selectedAudioOutputPersist.value)
      selectedAudioOutputPersist.value = newValue
  })

  onMounted(() => {
    if (selectedAudioInputEnabledPersist.value)
      void handleStartStream()
  })

  function resetState() {
    selectedAudioInputEnabledPersist.value = false
    stopPendingAudioInput = true
    stop()

    selectedAudioInputPersist.value = ''
    selectedAudioOutputPersist.value = ''
  }

  return {
    available,
    audioInputs: computed(() => sources.value.map(source => toMediaDeviceInfo(source, 'audioinput'))),
    audioOutputs: computed(() => sinks.value.map(sink => toMediaDeviceInfo(sink, 'audiooutput'))),
    selectedAudioInput: selectedAudioInputPersist,
    selectedAudioInputLabel: selectedSourceLabel,
    selectedAudioOutput: selectedAudioOutputPersist,
    selectedAudioOutputLabel: selectedSinkLabel,
    enabled,

    stream,

    askPermission: requestAccess,
    startStream: handleStartStream,
    stopStream: handleStopStream,
    bindSink,
    resetState,
  }
})
