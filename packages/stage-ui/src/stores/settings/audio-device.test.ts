import { getAudioSourcesAndSinks, registerAudioCaptureRuntime, resetAudioSourcesAndSinks } from '@proj-airi/multimodal-sdk'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

import { useSettingsAudioDevice } from './audio-device'

const mockAudioOutputs = ref([
  {
    deviceId: 'default',
    label: 'Default - Built-in Speakers',
  },
  {
    deviceId: 'vb-cable-id',
    label: 'CABLE Input (VB-Audio Virtual Cable)',
  },
])

const mockAudioInputs = ref([
  {
    deviceId: 'default',
    label: 'Default - Built-in Microphone',
  },
])

const audioRuntime = {
  sourcesAndSinks: {
    list: async () => ({
      sources: mockAudioInputs.value.map(device => ({ id: device.deviceId, label: device.label })),
      sinks: mockAudioOutputs.value.map(device => ({ id: device.deviceId, label: device.label })),
    }),
    requestAccess: async () => {},
    openSource: async () => {
      throw new Error('Audio source opening is not used by this suite.')
    },
    watch: () => () => {},
  },
  useAudioRecorder: () => {
    throw new Error('Audio recorder is not used by this suite.')
  },
}

let withdrawAudioRuntime: (() => void) | undefined

function registerAudioRuntime() {
  withdrawAudioRuntime = registerAudioCaptureRuntime(audioRuntime)
}

async function settle() {
  await Promise.resolve()
  await nextTick()
}

describe('useSettingsAudioDevice', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    resetAudioSourcesAndSinks()
    if (!withdrawAudioRuntime)
      registerAudioRuntime()
  })

  it('exposes audioOutputs and defaults selectedAudioOutput to empty string', async () => {
    const store = useSettingsAudioDevice()
    await settle()

    expect(store.audioOutputs).toHaveLength(2)
    expect(store.selectedAudioOutput).toBe('')
    expect(store.selectedAudioOutputLabel).toBe('Default Output Device')
  })

  it('updates selectedAudioOutput and routes sinkId through the SDK manager', async () => {
    const store = useSettingsAudioDevice()
    await settle()
    const setSinkId = vi.fn().mockResolvedValue(undefined)
    const unbind = getAudioSourcesAndSinks().bindSink({ setSinkId })
    setSinkId.mockClear()

    try {
      store.selectedAudioOutput = 'vb-cable-id'
      await settle()
      expect(store.selectedAudioOutput).toBe('vb-cable-id')
      expect(store.selectedAudioOutputLabel).toBe('CABLE Input (VB-Audio Virtual Cable)')
      expect(setSinkId).toHaveBeenCalledWith('vb-cable-id')
    }
    finally {
      unbind()
    }
  })

  it('resets selectedAudioOutput and its routed sink on resetState', async () => {
    const store = useSettingsAudioDevice()
    await settle()
    const setSinkId = vi.fn().mockResolvedValue(undefined)
    const unbind = getAudioSourcesAndSinks().bindSink({ setSinkId })
    setSinkId.mockClear()

    try {
      store.selectedAudioOutput = 'vb-cable-id'
      await settle()
      expect(setSinkId).toHaveBeenCalledWith('vb-cable-id')

      setSinkId.mockClear()
      store.resetState()
      await settle()
      expect(store.selectedAudioOutput).toBe('')
      expect(setSinkId).toHaveBeenCalledWith('')
    }
    finally {
      unbind()
    }
  })

  it('stays inert and leaves voice input disabled when audio input is unavailable', async () => {
    const list = vi.spyOn(audioRuntime.sourcesAndSinks, 'list').mockRejectedValue(new Error('unavailable'))
    resetAudioSourcesAndSinks()

    try {
      const store = useSettingsAudioDevice()
      await settle()

      expect(store.available).toBe(false)
      expect(store.audioInputs).toEqual([])
      expect(store.stream).toBeUndefined()
      await expect(store.startStream()).resolves.toBeUndefined()
      await expect(store.askPermission()).resolves.toBeUndefined()

      store.enabled = true
      expect(store.enabled).toBe(false)
    }
    finally {
      list.mockRestore()
      resetAudioSourcesAndSinks()
    }
  })
})
